import { submissionUnconfirmedFactsOf, type SubmissionUnconfirmedFacts } from './ad-error-class.ts'
import {
  ROW_AGENT_DIFFERENT,
  ROW_AGENT_MATCH,
  ROW_AGENT_UNREADABLE,
  agentProfileFor,
  agentProfileForRow,
  compareRowAgent,
  sameRowAgentComparison,
  supportedRowAgentOf,
  type RowAgentComparison,
  type SupportedPersonaAgentFields,
} from './agent-profiles.ts'
import {
  beginRunningAgentRead, invalidateRunningAgentReads, observeRunningAgentRow,
  recordRunningAgentLaunch, forgetRunningAgent, runningAgentProfileOf,
  watchRunningAgentRows, _resetRunningAgents, type RunningAgent, type RunningAgentRowObservation,
} from './running-agent.ts'
import type { AdInputHoldReading, AdInputHoldStore } from './ad-input-holds.ts'
import { buildAdInputHoldNotice, buildAdInputOutcomeLine, buildAdInputHoldClearedLine } from './ad-input-notices.ts'
/**
 * session-manager.ts — Library-backed startup orchestration for CSCB.
 *
 * The previous tmux-direct implementation has been replaced with calls to the
 * agent-director TypeScript library `Client` singleton. Spawns are
 * keyed by persona: instance ID `cscb_<key>`, tmux session
 * `slack_bot_<key>`, `relay_mode='on'`, and the labels `service=cscb`,
 * `persona=<key>` and `config_dir=<12 hex of the real effective
 * claude_config_dir>`, and no other label. Per-persona reconciliation uses
 * the collision-then-act dispatch:
 *
 *   1. Try `client.spawn(...)` directly: a plain first spawn from
 * `buildSpawnParams`, with no reuse flag, so a row that
 *      is already there collides and step 2 keeps its conversation.
 * 1a. A retired key: while the installed
 *      retired-key store (`setRetiredKeyStore`) has the key recorded, marked
 *      or not, every launch path for it makes no plain spawn and no `resume`.
 *      Its first launch is a reuse spawn of the same id in place of step 1
 *      (an ordinary fresh spawn with no row; a reset to a new life on a
 *      finished row); a live row makes it collide, and step 2's `get`
 *      decides: a finished row gets the replace step's reuse; with no "new
 *      life has begun" mark a live row (`pending` included) is the old life
 *      and goes through the live-row sequence with the retired-key flag;
 *      with the mark set a live row is the new life, handled by step 2's
 *      live branches as any live row. Every `resume` those branches would
 *      make is a reuse spawn instead, and the live-row sequence's start entry
 *      sets the retired-key flag for the key. A reuse spawn that succeeds for
 *      a key recorded both when its call was made and at its success sets
 *      its mark through the store and answers `fresh-retired`
 *      (`SPAWN_ACTION_FRESH_RETIRED`), a success like `spawned`, never turned
 *      into an amnesia result; a key recorded only while the call was in
 *      flight gets no mark and answers `spawned`. A mark whose write failed
 *      is held by the store and written again at the key's next launch
 *      decision.
 *   2. On `ErrInstanceIdCollision`, call `client.get(...)` through the shared
 * own-row read (`readPersonaOwnRow`). A read that latched
 *      the persona (a configured persona's own row reading `pending` with no
 *      launch start, or carrying a `provenance_conflict` note, or an UNUSABLE
 *      NAME answer) ends the ladder with `latched` before anything below,
 *      the `cwd` and `config_dir` guards included. A row whose `cwd`
 *      differs from the persona's working directory by real path is replaced
 * whatever its state, with no row deleted. Otherwise branch on the observed state (ended/missing
 *      → resume, or the replacement when `resume_enabled` is false; waiting
 *      → /mcp reconnect via sendKeys; working →
 *      wait for agent-director to report waiting, then reconnect;
 *      check_permission/ask_user → one one-line `read-pane` of the row:
 *      no-op on a pane or a read that could not answer, and a findMissing
 *      sweep, then resume or spawn once its row reads dead, when
 * agent-director finds no pane of its launch or no row; pending → the ladder's `pending` step: no-op with the
 *      persona's retry timer armed in pending-only mode for a covered row
 * , or the replacement when the row is not covered, its
 * `cwd` or `config_dir` label differing). Nothing is ever typed
 *      into a prompt. Before any resume, a row whose `config_dir` label is
 *      missing or differs from the persona's current effective
 *      claude_config_dir is replaced instead (a resume keeps the old config
 * dir). Every replacement goes
 * through one replace step (`replacePersonaRow`), which
 *      decides on the row state the path last read: a finished row (`ended`,
 *      `missing` or no row) gets a reuse spawn of the same id
 * (`reuseSpawnForPersona`), whose collision re-runs this
 *      get-then-act once (a second collision arms the collision cause
 *      and answers `retrying`, uncounted); a live row (`pending`
 * included) starts the live-row sequence, which ends in that
 *      reuse spawn, and the ladder answers `sequence-waiting` with no other
 *      call. A replacement at the resume step whose path last read the row
 *      live but holds no dead evidence reads the row again first, and the
 * fresh state decides. No ladder path deletes
 *      a row or kills one, and none launches over a live row. The `resume`'s
 * outcomes follow the contract through one handler shared with the live-row
 *      sequence's launch (`resumeAtSite`). A resume's `ErrSpawnNotResumable`
 * re-reads the row: `pending` goes to the ladder's
 *      `pending` step, with nothing counted or posted; another live state
 *      starts the live-row sequence, with the conversation kept, only when
 * the path holds dead evidence; anything else is a lost race:
 *      nothing is killed, deleted or launched, the retry timer is armed with
 *      the lost-race cause, and the ladder answers `retrying`, uncounted.
 *      Every plain spawn (the first, the retry after the collision `get`
 *      found no row, the one after `resume` found none, at both `resume`
 * sites) uses the outcome table through one handler
 *      (`plainSpawnOutcomeAt`): a later plain spawn's collision re-runs this
 *      get-then-act once, and a plain spawn's collision in that re-run arms
 *      the collision cause and answers `retrying`, uncounted; no collision,
 *      at a plain spawn, a reuse spawn or a `resume`, raises a spawn-failure
 * notice.
 *   3. Any other error raises a spawn-failure notice for the persona via
 *      `notifySpawnFailure` (through the per-persona notifier) and is logged,
 * except a refusal (`refusalAt`): an UNAVAILABLE,
 * ENVIRONMENT (`ErrTmuxNotAvailable`), CONFIG
 * (`ErrConfigMalformed`, the wrapper has raised the
 * `ad-config-malformed` outage) or UNCLASSIFIED (an
 *      `ErrInternal` other than an unusable recorded name, a store-open
 *      name, `ErrSystemInstallDisappeared`, any name CSCB gives no handling,
 *      a plain spawn's STATE or GONE name, and a resume's or a plain spawn's
 *      `ErrInvalidFlags` after its re-check) outcome at any
 *      spawn or resume, or a read error (an
 *      ENVIRONMENT, CONFIG or UNCLASSIFIED answer included) at the collision
 *      `get`. It is logged once and stops the ladder with `failed`, which
 *      the launch answers as `retrying` once that error armed the retry
 *      timer: no notice, no `spawn-failed` entry, no `dead-session`
 *      verdict, and no further launch. An `ErrTmuxSessionCreate` (LAUNCH
 *      FAILURE, decided by class) at any spawn or resume the ladder makes is
 * one counted launch failure: one
 *      line, the notice, a `spawn-failed` entry at start and `failed`;
 *      nothing is killed because of it and no spawn is made in its place,
 *      and the persona's retry timer is armed at once in pending-only mode,
 *      so that the retry's read of the row decides (`launchFailureResult`
 * ): a failed fresh spawn's `pending` row, never CSCB's
 *      own launch, is waited out through the pending-row rule and never
 * killed. An UNCLASSIFIED outcome has also been
 *      reported to the persona's unclassified-error episode
 *      (`src/persona-episodes.ts`). A `status` error in the working-row wait
 *      is no refusal: the wait goes on, or at its timeout ends
 * `not-reconnected` (`waitForWaitingAndReconnect`). The
 *      reconnect keystroke is one `send-keys`, never retried, decided by
 * reconnect row (`reconnectMcpWithCause`): it never
 *      raises a spawn-failure notice, and its `transient` answer ends the
 *      ladder `latched` for a latched persona and otherwise `retrying`,
 *      uncounted.
 * 4. A CONFLICT (`ErrTmuxSessionConflict`) at any
 *      spawn or resume the ladder makes (the first spawn, the retry spawn
 *      after the collision `get` found no row, the spawn after `resume`
 *      found none, the resume, and every reuse spawn of the same id: the
 *      replace step's and the one after resume's no-transcript answer) takes the
 *      CONFLICT row (`conflictAt`): the persona latches
 *      through the installed latch (`setConflictLatch`) with the refused
 *      operation "plain spawn", "reuse spawn" or "resume" and the row state the path last
 *      read before the call (one latch-time `status` read when it read
 *      nothing), and the ladder answers `latched`: no notice from here, no
 *      `spawn-failed` entry, nothing counted, and no further
 *      launch. A latched persona is not launched at all: `spawnForPersona`
 * answers `latched` with no agent-director call.
 *   5. An UNUSABLE NAME answer (an `ErrInternal` naming "the recorded tmux
 * session name") at any of those spawns or the
 *      resume takes the UNUSABLE NAME row (`unusableNameAt`): the persona
 *      latches with the case "unusable recorded name", the refused operation
 *      "none" and the row state the path last read (one latch-time `status`
 *      read when it read nothing), and the ladder answers `latched`, as at
 *      the CONFLICT row: no notice from here, no `spawn-failed` entry,
 *      nothing counted, and no further launch or reuse, so no
 *      tmux-touching call follows it. Every other `ErrInternal` stays
 *      UNCLASSIFIED (step 3). The persona teardown's kill
 *      (`killPersonaInstanceForTeardown`) latches nothing.
 * 5a. An `ErrInvalidFlags` at a reuse spawn of the same id (
 * ; `reuseSpawnFailedAt`) gets one immediate version re-check;
 *      unless it stops the server, the persona is held on `ErrInvalidFlags`
 *      through the installed hold (`setInvalidFlagsHold`) and the launch
 *      answers `held`: no notice, no `spawn-failed` entry, nothing counted or
 *      armed, and no other launch. A held persona is not launched at all:
 *      `spawnForPersona`, the live-row sequence's start entry and its
 *      sequence-launch entry answer `held` with no agent-director call. Only
 *      a reuse holds: a `resume`'s `ErrInvalidFlags` keeps the re-check,
 *      then UNCLASSIFIED (step 3).
 * 6. Every kill is a checked kill (`src/checked-kill.ts`,
 *): `killPersonaInstance` answers its outcome, `kill_sent`
 *      included, and never throws; its context (`KILL_CONTEXT_ATTEMPT` or
 *      `KILL_CONTEXT_TEARDOWN`) is required. The collision ladder makes no
 *      kill: a live row's kills are the live-row sequence's, which run
 *      through the bounded retry (`retryPersonaKill`, `src/kill-retry.ts`
 * ) as the restart path's kill does, and raise the retry's
 *      kill-failure alert decision (`raisePersonaKillFailureAlert`, through
 * the installed kill-failure alerts). The persona
 *      teardown's kill runs through the same bounded retry
 * (`killPersonaInstanceForTeardown`), arming nothing and
 *      latching nothing; its caller raises the alert decision on the
 *      persona-teardown route. No path here deletes a persona's row.
 *
 * Own-row reads: every `get` of a
 * persona's own row at the contract sites goes through `readPersonaOwnRow`, whose
 * act step (`actOnOwnRowRead`) the start sweep applies to each row of its
 * `list`, and every own-row `status` the session manager makes through
 * `readPersonaOwnRowStatus`, which applies the
 * own-row `status` step (`applyOwnRowStatusStep`; the liveness and reconnect
 * adapters in `src/server.ts` apply it after their own calls). Both apply
 * the row-read rule (`decideOwnRowRead`, `src/row-read-rules.ts`) to every
 * row or result they read: a configured persona's own row that reads
 * `pending` with no launch start latches the persona with the case "launch
 * start not recorded", whether or not it is the persona's
 * current life, and a `get` or `list` row carrying the `provenance_conflict`
 * note latches it with "conflicting labels" (a row with both latches with
 * the first only).
 * Any key's own row read live other than `pending` while the installed
 * retired-key store (`setRetiredKeyStore`) has the key recorded with its
 * mark set clears the key's entry, beside any latch the same read decides
 * the persona teardown kill's `status` read between its
 * tries applies that clear alone and latches nothing (`readTeardownKillRow`,
 *), and so does the start sweep kill's (`sweepKillRead`,
 *).
 * An UNUSABLE NAME answer to either read latches the persona with the state
 * unreadable. A read that latched answers `latched`, and the caller calls
 * nothing more for the persona: no `send-keys`, kill, delete or launch, and
 * no hand-off to the `pending` deferral or the pending-only retry. A row
 * either read reads `ended` or `missing`, or an `ErrSpawnNotFound` answer,
 * ends the persona's kill-failure episode silently.
 * Old-life holds: the server's one hold set
 * (`setOldLifeHolds`) is told of every read the session manager makes of a
 * row through one entry (`noteOldLifeRowRead`): the shared `get` and `status`
 * reads (so every kill retry's between-try read and the server's adapters
 * too), the teardown and start-sweep kills' between-try reads, every
 * completed `find-missing` run's `ids` and the start sweep's `list`. A read
 * of `ended` or `missing`, no row, or a listing in `ids` ends the hold on
 * that id, and a live `get` or `list` row's `cwd` re-points it; a recorded
 * key's reuse that began its new life ends the hold on `cscb_<key>`. No kill
 * outcome ends a hold. The start sweep begins holds, and a teardown or sweep
 * kill whose tries decided the ordinary kill-failure alert marks its hold
 * kill-failed. Every
 * outcome-only `read-pane` probes of a persona's own row go through
 * `readPersonaOwnPane`. Only AD success and error classes are consumed;
 * pane text is discarded. CONFLICT and UNUSABLE NAME latch the persona.
 *
 * Both row checks go through `compareRowToPersona`. At most one launch per
 * persona is in flight: a concurrent call for the same key
 * joins the running ladder. AD pre-trust handles folder trust; other
 * startup dialogs await a human. Every launch
 * first resolves the persona's claude_config_dir to a real path with no
 * lexical fallback (
 * `checkLaunchConfigDir`); when it cannot be resolved the launch makes no
 * agent-director call, keeps the row, hands the persona to the installed
 * hook (`setConfigDirUnresolvableHook`: the bring-up controller holds it
 * `retrying` and re-checks) and returns `deferred`. Every ladder run first
 * delegates native trust to agent-director,
 *), so the persona's `.claude.json` trust flags are set before
 * any spawn or resume.
 *
 * The start sweep (`reconcileOrphans`,
 *) makes one `list` of every `service=cscb` row in every state; a
 * list failure records `orphan-cleanup-list-failed` and the sweep does
 * nothing more. Over the whole list, before any kill, it applies the shared
 * own-row read's act step to each row whose id is a key's own, so a
 * configured persona whose own row carries `provenance_conflict` or reads
 * `pending` with no launch start latches (once per episode, after a restart
 * too), and a marked retired key's row read live other than
 * `pending` clears its entry; a latched persona's own row and
 * every row labelled with it are then left unkilled for the whole pass,
 * whatever else the sweep would decide for them.
 * Next, in one write before the first kill, it records as retired the key
 * of every listed row labelled with a persona absent from the applied
 * configuration, with the cause `absent-at-start`;
 * a failed write leaves the file as it was while the store holds those keys
 * in memory, and the sweep goes on. That batch record precedes every kill.
 * Eligible applied-own-row listing holds begin before the first kill;
 * a stray's listing hold begins beside its lazy Full Row read, just before
 * that stray's own kill. A hold needs a live row (`pending` included), a key
 * recorded as retired without the "new life has begun" mark, and a known
 * `cwd`. Applied own rows are read with get, live or finished, before their
 * verdicts. A stray spared for a latch gets no get; if its eligible hold's
 * directory is unknown, the sweep reports that the hold could not start.
 * Holds live in server memory, so this restores after a restart the known
 * holds apply step 1 began. It kills, with the result checked,
 * each remaining live row with a persona absent from the applied
 * configuration, an instance ID other than `cscb_<key>`, or a `cwd` other
 * than its persona's working directory, and each live pre-persona row (no
 * `persona` label); a finished row is never killed (each kill a
 * checked kill, run through the bounded retry with
 * one pass budget; no kill latches anything or arms a retry timer).
 * It deletes no row (amending): every
 * row is kept, whatever its kill's outcome, pre-persona and absent-persona
 * rows are never resumed, and agent-director's `expire` removes them later.
 * A kill that did not succeed holds the row's `cwd` for an old life (its
 * old key the `persona` label's key, or the instance id for a pre-persona
 * row or an id that is not the label's `cscb_<key>`), marked kill-failed
 * when its tries decided the ordinary kill-failure alert;
 * no hold begins once the sweep has stopped.
 * One findMissing run follows the kills, over every row given one, so a
 * killed row reads `missing` once its session is gone and isn't killed again
 * at the next start, and one summary line ends the sweep. Once the server
 * begins shutting down, the sweep makes no further agent-director call. While a
 * persona's working directory cannot be resolved to a real path, neither the
 * sweep nor the collision ladder acts on `cwd` grounds on a row whose `cwd`
 * has no real path either: the sweep defers the check to the
 * launch, and the ladder keeps the row and fails the launch instead. A row
 * whose `cwd` resolves to an existing directory is still a `cwd` mismatch.
 *
 * At start, `startupSessionManager` brings each applied persona up through
 * the procedure (`persona-start.ts`, driven by the bring-up
 * controller in `persona-bringup-controller.ts`): the local credentials and
 * working-directory checks, Slack validation and connection (every persona at
 * once), then the launch through `spawnForPersona` (at most `concurrency` at
 * a time) for each persona that is up. A launch that starts waiting for a
 * `working` row is left to finish in the background, still in flight, so the
 * pass does not wait for it. A restart (`launchSession`) runs the
 * launch only, and only while the caller's gate says the persona is up.
 * Every collision ladder runs as a launch attempt for its persona: an UNAVAILABLE, ENVIRONMENT, CONFIG or UNCLASSIFIED outcome, or a
 * `status`, `get` or `list` error, inside it arms the persona's retry timer, and a `failed`
 * launch whose last agent-director error armed it answers `retrying`
 * (`SPAWN_ACTION_RETRYING`), which the restart path never
 * counts and the start pass counts only in its `retrying` count.
 *
 * The live-row sequence (`src/live-row-sequence.ts`) runs
 * through the dependencies `buildLiveRowSequenceDeps` binds to the shared
 * entries here, and makes its final launch through one launch call,
 * `launchForLiveRowSequence`: a `resume` whose outcomes follow the contract
 * through the one handler the collision ladder's `resume` uses too
 * (`resumeAtSite`), its no-transcript answers going on to the no-transcript
 * step (`noTranscriptReuse`, after `ErrJsonlMissing`
 * the lost-transcript diagnosis, then the reuse spawn), its
 * `ErrSpawnNotFound` to one plain spawn and its `ErrSpawnNotResumable` to
 * one re-read that ends the sequence without its launch (never a
 * second sequence), or the reuse spawn
 * (`reuseSpawnForPersona`
 * `buildSpawnParams` with the reuse flag, its outcomes
 * classified by class), whose collision ends the sequence without its launch;
 * the entry counts its launch's result once. Sequences run in the
 * server's one registry (`setLiveRowSequenceRegistry`),
 * reached through the start entry (`startLiveRowSequence`) and the running
 * query (`isLiveRowSequenceRunning`); a latch of the persona stops its
 * sequence (the set observer the installers register). While a sequence runs
 * for a persona, every launch path for it answers `sequence-waiting` with no
 * agent-director call (the gate in `spawnForPersona`, which `launchSession`
 * answers as the uncounted `'refused'`); the sequence's own launch,
 * `launchForLiveRowSequence`, is exempt, and makes no call once the sequence
 * is stopped. Its production starters are the collision ladder's
 * replacement sites, through the replace step (`replacePersonaRow`
 *): a live row there (`pending` included) starts a sequence with the
 * conversation not kept and alert context `recovery`; and the ladder's
 * `resume` answering `ErrSpawnNotResumable` on a path that holds dead
 * evidence no read of the row as finished or gone has voided (dead evidence
 * covers one life), whose re-read finds the row live other than `pending`
 * (`spawnNotResumableAtLadder`): a sequence with the
 * conversation kept, which ends in `resume`. Either way the launch answers
 * `sequence-waiting`. The sequence's launch is never part of the start pass:
 * it runs detached, after its starter's answer was counted, and passes the
 * start flag false, so it writes no startup-errors entry (the lost-transcript
 * diagnosis at its `resume` keeps its lines and notices).
 *
 * The old-life wait is the sequence's
 * no-launch form on a held old row's instance id, started in the same
 * registry through `ensureOldLifeWait` with its own dependencies
 * (`buildOldLifeWaitDeps`): every call under the old key (or the instance id
 * standing in), arming nothing for it, its kill keeping its tries until a
 * shutdown, the last waiter's teardown or, on a configured persona's own
 * row, that persona's latch, and ending them as a success when the hold
 * ends; its end handler routes the round's results by class
 * (`src/old-life-wait.ts`): log-only entries, the old row's
 * unclassified-error episode (keyed by the instance id), the hold's
 * kill-failed mark, and each waiting persona's retry timer. A hold's end
 * stops its wait and ends that episode; the
 * registry's close stops it at shutdown. While a wait runs for a hold a
 * persona waits on, that persona's retries are blocked
 * (`personaRetryBlockCause`) and a lost message reports `restarting`
 * (`isSequenceOrOldLifeWaitRunning`); once the hold's kill has failed, it
 * reports `kill-failed` (`waitsOnKillFailedHold`). A launch of a persona
 * whose own row carries a wait answers `sequence-waiting` with the persona
 * recorded as waiting on that hold and its retry timer armed.
 *
 * What a hold refuses: while a directory
 * D is held, session admission refuses a session opened from D
 * (`oldLifeHeldDirectory`, the held-directory query `main()` gives
 * `decideSessionAdmission`); no `/mcp reconnect` is typed into a held own
 * row (`reconnectMcpWithCause`'s guard, `isOwnRowOldLifeHeld`); and no
 * persona whose working directory is D is launched: the hold step
 * (`oldLifeHoldStep`), at `spawnForPersona`'s old-life gate, at the
 * sequence-launch entry and at the restart path's old-life hook, records the
 * persona as waiting, starts the hold's wait (`ensureOldLifeWait`) when it is
 * not running and arms its retry timer, and the launch answers
 * `sequence-waiting`. A hold on the persona's own row is not the gate's: a
 * destructive modify's same-key new half waits by the retired-key rule, and
 * a held own row of a key not recorded is replaced through the live-row
 * sequence. Once a hold ends, `main()`'s end observer
 * (`createOldLifeHoldEndRetry`) retries each persona recorded as waiting on
 * it at once, one waiting on its own row once the wait the end stopped
 * there has settled; a persona teardown forgets the key's waits and stops a
 * wait no persona left waits on (`forgetOldLifeWaits`).
 *
 * The latch re-check: `buildLatchRecheck`
 * composes the re-check timers (`src/conflict-latch.ts`) over the round,
 * `runLatchRecheckRound`, which `main()` and the recovery harness build
 * alike. Each round of a latched persona runs inside its no-information
 * scope (`runInLatchRecheck`, `src/unavailable-retry.ts`): step 1's read
 * through the shared own-row reads, then exactly the one call the decision
 * (`decideLatchRecheck`) names, or none: the one-line probe or lap
 * `read-pane` through the wrapper, a retry through the one handler for each
 * launch (`plainSpawnOutcomeAt`, `reuseSpawnForPersona`, `resumeAtSite`),
 * registered as the persona's launch in flight, or one run of the restart
 * path's decision (`runRestartWorkInTurn`, `src/restart.ts`) with the
 * re-check's permit, which every latched gate and mid-path stop honours for
 * that run only (`holdsLatchRecheckPermit`, read by `latchGateReadingOf`).
 * Inside the scope, the handlers hand an answer that clears the latch to the
 * clear hand-off before their after-launch step and before a definite
 * failure's class handling (`clearLatchBeforeOutcome`); a collision gives no
 * information (`latchRecheckCollided`); an UNAVAILABLE answer makes no `get`
 * (`afterLaunchUnavailable`); and a CONFLICT or UNUSABLE NAME relatches with
 * the state the re-check read, never a latch-time read. Outside it, a launch
 * whose persona was latched elsewhere during its awaited call sets nothing
 * on its own CONFLICT or UNUSABLE NAME (`latchedElsewhereDuringCall`). A
 * probe that finds the condition cleared is followed, in the round, by one
 * bypassing `find-missing` and exactly one retry
 * (`latchRecheckClearedProbeRetry`); a "this row's own id" single retry
 * refused again drops the probe for the episode.
 *
 * The clear: the clear hand-off clears through the
 * one clear entry (`createLatchClear`, `src/conflict-latch.ts`: one recovery
 * post, the episode ended, the timer stopped). After a clear that launched
 * nothing (step 1's, a "launch start not recorded" row read finished, a
 * "conflicting labels" `pending` `read-pane`), and after a clear by hand, the
 * after-clear sequence's run follows as one job in the persona's lifecycle
 * serializer turn (right after the round, in the round's turn; for a clear
 * by hand, one job submitted through the serializer whose first step is the
 * clear itself, `runLatchClearSequence`), outside the round's scope: one
 * bypassing `find-missing` after step 1's
 * clear and a clear by hand, then the persona retried at once through the
 * in-turn retry entry (`runRestartRetryInTurn`). A clear by hand that clears
 * a latch also resets the persona's restart failure count before that retry
 * (`resetRestartFailures`), so the restart cap does not refuse
 * that retry; the re-check's own clears leave the count as it is. From
 * the clear to the run's end the persona is held active
 * (`holdRestartActive`), so the health tick reads nothing of it meanwhile. A
 * clear by a retry that was not refused keeps that retry's outcome.
 *
 * No tmux process-tree walks, no JSONL existence checks for resume eligibility:
 * the library encapsulates both.
 *
 * SPDX-License-Identifier: MIT
 */

import { ENTER_DELAY_MS } from './delivery-constants.ts'
import { REPLY_TOOL_PREALLOWED_LABEL } from './reply-reminder.ts'
import type { DeliveryLifecycle, ReconnectInput } from './delivery-lifecycle.ts'
import { deliveryTextWasRefused, mayScheduleMcpReconnect, ownsMcpReconnect, retireProfileSkippedReconnect, type McpReconnectOwnership } from './delivery-engine.ts'
import {
  COVERED_RESUME_DEFERRED,
  COVERED_RESUME_REPLACEMENT,
  COVERED_RESUME_RESUMED,
  createCoveredReconnect,
  isCoveredRow,
  buildCoveredRestartNotice,
  buildCoveredRecoveryUnconfirmedNotice,
  type CoveredResumeDecision,
  type CoveredPauseDecision,
} from './covered-delivery.ts'
import type { CoveredReconnectRefusals } from './covered-reconnect-refusals.ts'
import { decideGate, createDeliveryPolicyState, type DeliveryReading } from './delivery-policy.ts'
import type {
  Client,
  FindMissingResult,
  GetResult,
  ListRow,
  ResumeResult,
  SpawnParams,
  SpawnResult,
  StatusResult,
} from 'agent-director'
import type { PreTrust } from './ad-phase1-types.ts'
import { describeTranscriptReference } from './session-transcript.ts'
import {
  type Persona,
  type ConfiguredPersona,
  isSupportedPersona,
  isRefusedPersona,
  type PersonaConfig,
  type StrictRealPathFs,
  MCP_SERVER_NAME,
  channelModeOf,
  resolveRealPathStrict,
  resolveServerStateDir,
  tryResolveRealPath,
} from './config.ts'
import { REPLY_TOOL_ALLOW_RULE } from './agent-director-template.ts'
import type { LaunchPromptContext, LaunchPromptPreparation } from './bot-system-prompt.ts'
export type { LaunchPromptPreparation } from './bot-system-prompt.ts'
import { BOT_MCP_URL_LABEL_KEY, botMcpUrl, botMcpUrlLabelValue } from './bot-mcp-url.ts'
import { recordReactionsInForce } from './reactions-in-force.ts'
import { checkPersonaConfigDir, type ConfigDirCheckResult } from './persona-bringup.ts'
import type { PersonaCheckFailure } from './persona-diagnostics.ts'
import {
  CONFIG_DIR_LABEL_PREFIX,
  EFFORT_LABEL_KEY,
  MODEL_LABEL_KEY,
  PERSONA_INSTANCE_ID_PREFIX,
  PERSONA_LABEL_KEY,
  PERSONA_LABEL_PREFIX,
  SERVICE_LABEL,
  configDirLabelValue,
  effortLabelValue,
  modelLabelValue,
  personaInstanceId,
  personaSpawnEnv,
  personaTmuxSessionName,
  renderPersonaRef,
  resolveClaudeConfigDir,
  resolvePersonaAgentFolder,
  personaPromptFilePath,
  startValueLabels,
  tmuxExactSessionTarget,
  type StartLabelKey,
} from './persona-identity.ts'
import { getClient } from './agent-director-client.ts'
import {
  armPendingOnlyAfterLaunchFailure,
  armPendingOnlyForPendingRow,
  clearOutageFlag,
  endTmuxUnresponsiveForLaunchRow,
  getOutageFlags,
  raiseAdConfigMalformed,
  raiseTmuxUnavailable,
  reportAgentDirectorError,
  reportDeferredUnavailable,
  reportLostRaceAtSite,
  reportReuseCollisionAtSite,
  reportSystemPromptFailureAtSite,
  reportUnclassifiedAtSite,
  setOutageFlag,
  withOutageDetection,
  setOutageEligibilityQuery,
  PersonaEligibilityChanged,
  outageClientFor,
  withSpawnDetection,
  type OutageDetectionOptions,
} from './outage-state.ts'
import {
  AgentDirectorError,
  ErrInstanceIdCollision,
  ErrJsonlMissing,
  ErrJsonlNeverWritten,
  ErrNoSessionId,
  ErrSpawnCapReached,
  ErrSpawnNotFound,
  ErrSpawnNotInteractive,
  ErrDialogMaybeOpen,
  ErrSpawnNotResumable,
  ErrUnknownErrorName,
  ERR_SPAWN_NOT_FOUND_NAME,
} from './agent-director-errors.ts'
import {
  AD_ERROR_CLASS_CONFIG,
  AD_ERROR_CLASS_CONFLICT,
  AD_ERROR_CLASS_DIRECTORY,
  AD_ERROR_CLASS_ENVIRONMENT,
  AD_ERROR_CLASS_GONE,
  AD_ERROR_CLASS_LAUNCH_FAILURE,
  AD_ERROR_CLASS_STATE,
  AD_ERROR_CLASS_UNAVAILABLE,
  AD_ERROR_CLASS_UNCLASSIFIED,
  AD_ERROR_CLASS_UNUSABLE_NAME,
  adKillCall,
  type AdErrorClass,
  type AdKillCall,
  type AdVerb,
  classifyAdError,
  classifyWithInvalidFlagsRecheck,
  conflictDescriptionOf,
  describeAdErrorClassification,
  describeAdFailureForLog,
  describeAgentDirectorFailure,
  isAdErrorInstance,
  isInvalidFlagsError,
  isLaunchTimeoutError,
  LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT,
  LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE,
  launchTimeoutFormOf,
  unclassifiedClassificationOf,
  type LaunchTimeoutForm,
  type InvalidFlagsError,
} from './ad-error-class.ts'
import { RECHECK_OUTCOME_STOP, lastAdVersionSeen } from './ad-version-gate.ts'
import {
  INVALID_FLAGS_HOLD_DECISION_STOP,
  decideInvalidFlagsHold,
  describeHoldVersion,
  invalidFlagsHeldNoLaunchLine,
  type InvalidFlagsHold,
} from './invalid-flags-hold.ts'
import {
  KILL_OUTCOME_KILLED,
  KILL_OUTCOME_NOT_KILLED,
  KILL_REFUSAL_AT_KILL,
  KILL_REFUSAL_AT_READ,
  checkedKill,
  describeKillOutcome,
  killLetsNextStepRun,
  killOutcomeStopsServer,
  type KillOutcome,
  type KillRefusal,
} from './checked-kill.ts'
import {
  KILL_FAILURE_CONTEXT_OLD_LIFE_WAIT,
  KILL_FAILURE_CONTEXT_RECOVERY,
  KILL_FAILURE_CONTEXT_START_SWEEP,
  KILL_FAILURE_CONTEXT_STUCK_LAUNCH_ABORT,
  KILL_FAILURE_VERSION_ORDINARY,
  KILL_FAILURE_VERSION_SURVIVOR,
  ORPHAN_CLEANUP_LABEL,
  describeKillFailureDescriptions,
  killFailureAlertContentOf,
  killFailureAlertEntryText,
  killFailureAlertText,
  selectKillFailureAlertRoute,
  type KillFailureAlertContext,
} from './kill-failure-alert.ts'
import {
  KILL_FAILURE_END_ROW_FINISHED,
  KILL_FAILURE_END_ROW_GONE,
  PERSONA_UNCLASSIFIED_ERROR_LABEL,
  UNCLASSIFIED_ERROR_END_HOLD_ENDED,
  createPersonaEpisodes,
  createUnclassifiedErrorEpisodes,
  type KillFailureAlerts,
  type KillFailureEndReason,
  type PersonaEpisodes,
  type PersonaEpisodesClock,
  type UnclassifiedErrorEpisodes,
} from './persona-episodes.ts'
import {
  KILL_RETRY_ALERT_NONE,
  KILL_RETRY_ALERT_ORDINARY,
  KILL_RETRY_END_READ_LATCHED,
  KILL_RETRY_END_STOPPED,
  KILL_RETRY_READ_FAILED,
  KILL_RETRY_READ_SKIPPED,
  KILL_RETRY_READ_LATCHED,
  KILL_RETRY_READ_NO_ROW,
  KILL_RETRY_READ_STATE,
  KILL_RETRY_SEED_LIVE_UNREAD,
  KILL_RETRY_SEED_NOT_LIVE_VALUE,
  KILL_RETRY_SYSTEM_CLOCK,
  createKillRetryPassBudget,
  killRetrySeedIsLive,
  killRetrySeedOfState,
  killRetryStopped,
  runKillRetry,
  type KillRetryAlert,
  type KillRetryPassBudget,
  type KillRetryRead,
  type KillRetryResult,
  type KillRetrySeed,
  type KillRetryWait,
} from './kill-retry.ts'
import {
  PANE_READ_ABSENT,
  PANE_READ_CONFIG,
  PANE_READ_CONFLICT,
  PANE_READ_ENVIRONMENT,
  PANE_READ_GONE,
  PANE_READ_LATCHED,
  PANE_READ_NOT_READ_LATCHED,
  PANE_READ_PANE,
  PANE_READ_UNAVAILABLE,
  PANE_READ_UNCLASSIFIED,
  PANE_READ_UNUSABLE_NAME,
  paneReadClassNote,
  PROBE_PANE_READ_LINES,
  paneReadFailureOf,
  type PaneReadConflict,
  type PaneReadFailure,
  type PaneReadOutcome,
  type PaneReadUnclassified,
  type PaneReadUnusableName,
} from './pane-read.ts'
import {
  CONFLICT_LATCH_SET_LATCHED,
  CONFLICT_LATCH_SET_RELATCHED,
  CONFLICT_LATCH_SET_SAME_CASE,
  LATCH_CASE_CONFLICTING_LABELS,
  LATCH_CASE_LAUNCH_START_NOT_RECORDED,
  LATCH_RECOVERY_REASON_CLEARED_BY_HAND,
  LATCH_RECOVERY_REASON_RELAUNCH_NOT_REFUSED,
  LATCH_RECOVERY_REASON_RETRY_NOT_REFUSED,
  RECHECK_CALL_FINISHED_ROW,
  RECHECK_CALL_NONE,
  RECHECK_CALL_PENDING_READ_PANE,
  RECHECK_CALL_PLAIN_SPAWN,
  RECHECK_CALL_PROBE,
  RECHECK_CALL_RESTART_DECISION,
  RECHECK_CALL_RESUME,
  RECHECK_CALL_REUSE_SPAWN,
  RECHECK_CLEARED_BY_FINISHED_ROW_RETRY,
  RECHECK_CLEARED_BY_LAUNCH_START_FINISHED,
  RECHECK_CLEARED_BY_PENDING_READ_PANE,
  RECHECK_CLEARED_BY_RESTART_DECISION,
  RECHECK_CLEARED_BY_RETRY,
  RECHECK_CLEARED_BY_STEP_1,
  RECHECK_CLEARS_THAT_LAUNCHED_NOTHING,
  RECHECK_READING_FAILED,
  RECHECK_READING_FAILED_VALUE,
  RECHECK_READING_NO_ROW,
  RECHECK_READING_NO_ROW_VALUE,
  RECHECK_READING_STATE,
  RECHECK_STEP_NO_INFORMATION,
  RECHECK_STEP_TABLE,
  RECHECK_VERDICT_CLEARED,
  RECHECK_VERDICT_RELATCH,
  RECHECK_VERDICT_UNUSABLE_NAME,
  createLatchClear,
  createLatchRecheckController,
  decideClearedProbeRetry,
  decideFinishedRowLaunch,
  decideLatchRecheck,
  decideLatchRecheckPendingReadPane,
  decideLatchRecheckProbe,
  latchRecheckRoundLine,
  RECHECK_LINE_STEP_NOT_DECIDED,
  type LatchRecheckLineStep,
  type ConflictNoticeEpisodes,
  type LatchCase,
  type LatchClear,
  type LatchRecheckCall,
  type LatchRecheckClearHandOff,
  type LatchRecheckClearedBy,
  type LatchRecheckClock,
  type LatchRecheckController,
  type LatchRecheckPaneAnswer,
  type LatchRecheckReading,
  type LatchRecoveryReason,
  CONFLICT_NOTICE_HUMAN_ONLY_LINE,
  LATCH_CASE_NOT_THIS_LAUNCH,
  LATCH_CASE_OWN_ID,
  LATCH_ROW_STATE_KIND_NO_ROW,
  LATCH_ROW_STATE_KIND_READ,
  LATCH_ROW_STATE_KIND_UNREADABLE,
  LATCH_ROW_STATE_NO_ROW,
  LATCH_ROW_STATE_UNREADABLE,
  REFUSED_OPERATION_NEXT_CHECK_OR_RECOVERY,
  REFUSED_OPERATION_PLAIN_SPAWN,
  REFUSED_OPERATION_RESUME,
  REFUSED_OPERATION_REUSE_SPAWN,
  describeLatchRowState,
  isUnusableNameError,
  latchRowStateRead,
  launchStartNotRecordedSetInput,
  notConfiguredLatchOutcome,
  recogniseConflictCase,
  unusableNameSetInput,
  LATCH_CASE_UNUSABLE_RECORDED_NAME,
  REFUSED_OPERATION_NONE,
  type ConflictLatch,
  type ConflictLatchCase,
  type ConflictLatchRecord,
  type ConflictLatchSetEvent,
  type ConflictLatchSetOutcome,
  type LatchRowState,
  type RefusedOperation,
} from './conflict-latch.ts'
import {
  LATCHING_LIVENESS_NOTE,
  decideOwnRowRead,
  decideRetiredEntryClear,
  isLatchingLivenessNote,
  isPersonaOwnRow,
  type RowReadClearDecision,
  type RowReadLatchDecision,
  type RowReadRow,
} from './row-read-rules.ts'
import {
  OLD_LIFE_HOLD_CAUSE_START_SWEEP_KILL,
  OLD_LIFE_HOLD_CAUSE_START_SWEEP_LISTING,
  OLD_LIFE_HOLD_END_FIND_MISSING_IDS,
  OLD_LIFE_HOLD_END_NEW_LIFE,
  OLD_LIFE_HOLD_END_READ_ENDED,
  OLD_LIFE_HOLD_END_READ_MISSING,
  OLD_LIFE_HOLD_LOG_PREFIX,
  RETIRED_KEY_CAUSE_ABSENT_AT_START,
  RETIRED_KEYS_NOT_RECORDED,
  RETIRED_KEYS_UNCHANGED,
  RETIRED_KEYS_WRITE_FAILED,
  RETIRED_KEYS_WRITTEN,
  oldLifeKeyOf,
  type OldLifeHold,
  type OldLifeHoldEndObserver,
  type OldLifeHoldEndReason,
  type OldLifeHoldPersona,
  type OldLifeHoldSet,
  type RetiredKeyStore,
} from './retired-keys.ts'
import {
  RETRY_BLOCK_LAUNCH,
  RETRY_BLOCK_LIVE_ROW_SEQUENCE,
  RETRY_BLOCK_OLD_LIFE_WAIT,
  claimTimerRetryRuleRun,
  currentAttemptLastError,
  holdsLatchRecheckPermit,
  isInsideLatchRecheck,
  isInsideTimerRetry,
  latchRecheckScopeOf,
  runInAttempt,
  runInLatchRecheck,
  runOutsideAttempts,
  unavailableRetryCauseFor,
  UNAVAILABLE_RETRY_CAUSE_LOST_RACE,
  UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD,
  UNAVAILABLE_RETRY_CAUSE_COLLISION,
  UNAVAILABLE_RETRY_CAUSE_SEQUENCE_ENDED,
  UNAVAILABLE_RETRY_CAUSE_SEQUENCE_NOT_JUDGED,
  UNAVAILABLE_RETRY_PENDING_STEP_KEPT,
  UNAVAILABLE_RETRY_PENDING_STEP_LATCHED,
  UNAVAILABLE_RETRY_PENDING_STEP_ROW,
  UNAVAILABLE_RETRY_PENDING_STEP_SEQUENCE_STARTED,
  UNAVAILABLE_RETRY_ROW_ABSENT,
  type AttemptView,
  type LatchRecheckPermit,
  type LatchRecheckScope,
  type RetryBlockCause,
  type RetryRunGateDeps,
  type UnavailableRetryPendingStep,
  type UnavailableRetryRowRead,
  type UnavailableRetryTriggerSink,
} from './unavailable-retry.ts'
import {
  LIVE_ROW_ARM_ENDED,
  LIVE_ROW_ARM_LOST_RACE,
  LIVE_ROW_ARM_NOT_JUDGED,
  LIVE_ROW_ARM_COLLISION,
  LIVE_ROW_LAUNCH_ANSWER_LAUNCHED,
  LIVE_ROW_LAUNCH_REUSE,
  LIVE_ROW_LAUNCH_SUCCESS_ACTIONS,
  LIVE_ROW_NOT_LAUNCHED_CAPPED,
  LIVE_ROW_NOT_LAUNCHED_NOT_APPLIED,
  LIVE_ROW_NOT_LAUNCHED_NOT_RESUMABLE,
  LIVE_ROW_NOT_LAUNCHED_NOT_RESUMABLE_LATCHED,
  LIVE_ROW_NOT_LAUNCHED_NOT_RESUMABLE_PENDING,
  LIVE_ROW_NOT_LAUNCHED_REUSE_COLLISION,
  LIVE_ROW_NOT_LAUNCHED_SPAWN_COLLISION,
  LIVE_ROW_NOT_LAUNCHED_STOPPED,
  LIVE_ROW_OUTCOME_NOT_LAUNCHED,
  LIVE_ROW_READ_ABSENT,
  LIVE_ROW_READ_LATCHED,
  LIVE_ROW_READ_REFUSED,
  LIVE_ROW_READ_SKIPPED,
  LIVE_ROW_READ_ROW,
  LIVE_ROW_RUN_FAILED,
  LIVE_ROW_RUN_JUDGED_ALIVE,
  LIVE_ROW_RUN_LATCHED,
  LIVE_ROW_RUN_LEFT_LIVE,
  LIVE_ROW_RUN_MARKED_MISSING,
  LIVE_ROW_RUN_NOT_JUDGED,
  LIVE_ROW_RUN_REFUSED,
  LIVE_ROW_SEQUENCE_ENTRY_GET,
  LIVE_ROW_SEQUENCE_ENTRY_KILL,
  LIVE_ROW_SEQUENCE_LOG_PREFIX,
  LIVE_ROW_START_ALREADY_RUNNING,
  LIVE_ROW_START_STARTED,
  LIVE_ROW_SEQUENCE_NO_ROW,
  LIVE_ROW_SEQUENCE_SITE,
  LIVE_ROW_STOP_HOLD_ENDED,
  LIVE_ROW_STOP_LATCHED,
  LIVE_ROW_STOP_SHUTDOWN,
  LIVE_ROW_STOP_TEARDOWN,
  agentSwitchFreshStartLine,
  agentSwitchWaitingLine,
  agentUnreadableDeferLine,
  freshStartLine,
  liveRowStopCauseText,
  mcpUrlFreshStartLine,
  type LiveRowSequenceArmCause,
  type LiveRowSequenceDeps,
  type LiveRowSequenceLastRead,
  type LiveRowSequenceLaunchKind,
  type LiveRowSequenceNotLaunchedReason,
  type LiveRowSequenceOutcome,
  type LiveRowSequencePersonaFacts,
  type LiveRowSequenceRead,
  type LiveRowSequenceRegistry,
  type LiveRowSequenceRequest,
  type LiveRowSequenceRunPlacement,
  type LiveRowSequenceStartAnswer,
  type LiveRowSequenceStopReason,
  type LiveRowSequenceStopSignal,
  type RetiredKeyAttemptStart,
} from './live-row-sequence.ts'
import {
  OLD_LIFE_WAIT_AT_FIND_MISSING,
  OLD_LIFE_WAIT_AT_GET,
  OLD_LIFE_WAIT_AT_KILL,
  OLD_LIFE_WAIT_AT_STATUS_READ,
  OLD_LIFE_WAIT_LOG_PREFIX,
  OLD_LIFE_WAIT_ROUTED_CONTEXT,
  OLD_LIFE_WAIT_SEED_LIVE_UNREAD,
  OLD_LIFE_WAIT_SITE,
  decideOldLifeWaitEnd,
  oldLifeWaitEndLine,
  oldLifeWaitRef,
  oldLifeWaitRefusalNoticeText,
  type OLD_LIFE_WAIT_ARM_CAUSE,
  type OldLifeWaitRefusal,
  type OldLifeWaitRefusalAt,
} from './old-life-wait.ts'
import { recordStartupError } from './startup-errors.ts'
import { getSessionByPersona, type SessionHeldDirectory } from './registry.ts'
import {
  PERSONA_TEARDOWN_NOTICE_DURING_WAIT,
  PERSONA_TEARDOWN_NOTICE_LABEL,
  firstNoticeLine,
  notifySafely,
  personaTeardownNoticeEntryText,
  type PersonaNoticeOptions,
  type PersonaNotify,
} from './persona-notifier.ts'
import type { PersonaBringUpFailure } from './persona-start.ts'
import type { PersonaBringUpController, PersonaBringUpOutcome } from './persona-bringup-controller.ts'
import {
  describeLogMessage,
  describeThrownValue,
  describeThrownValueWithoutStack,
  isSafeIdentifier,
  renderLogMessageText,
} from './persona-connection-errors.ts'
import { describeDestinationFailureCause } from './persona-destination.ts'
import { escapeSlackControlCharacters } from './slack-text-escape.ts'
import { redactSlackLogText } from './slack-log-redaction.ts'
import {
  RESTART_FAILURE_CAP,
  RESTART_OUTCOME_ALREADY_CONNECTED,
  RESTART_OUTCOME_CAPPED,
  RESTART_OUTCOME_COUNTED_FAILURE,
  RESTART_OUTCOME_LAUNCHED,
  RESTART_OUTCOME_RECONNECTED,
  LAUNCH_RESUMED_UNREPORTED,
  holdRestartActive,
  recordLaunchResultOutsideRestartWork,
  scheduleRestart,
  runRestartRetryInTurn,
  runRestartWorkInTurn,
  type LaunchSessionResult,
  type RestartRetryOutcome,
} from './restart.ts'
import { isAtCap } from './backoff.ts'
import {
  AGENT_DIRECTOR_DEAD_STATES,
  AGENT_DIRECTOR_LIVE_STATES,
  AGENT_DIRECTOR_PENDING_STATE,
  LIVENESS_DEAD_ROW_NO_ROW,
  deadRowReadOf,
  pendingLaunchStartOf,
  type LivenessReading,
} from './liveness-reading.ts'
import {
  PENDING_ROW_COVERED,
  PENDING_ROW_GET_ABSENT,
  PENDING_ROW_GET_LATCHED,
  PENDING_ROW_GET_REFUSED,
  PENDING_ROW_GET_SKIPPED,
  PENDING_ROW_GET_ROW,
  PENDING_ROW_RELAUNCH_KEPT,
  PENDING_ROW_RELAUNCH_LATCHED,
  PENDING_ROW_RELAUNCH_SEQUENCE_STARTED,
  PENDING_ROW_RULE_GONE,
  PENDING_ROW_RULE_HELD,
  PENDING_ROW_RULE_LATCHED,
  PENDING_ROW_RULE_LIVE,
  PENDING_ROW_RULE_ORIGIN_RETRY,
  PENDING_ROW_RULE_READ_REFUSED,
  PENDING_ROW_RULE_REFUSAL,
  PENDING_ROW_RULE_SKIPPED,
  PENDING_ROW_RULE_RELAUNCH,
  PENDING_ROW_RUN_FAILED,
  PENDING_ROW_RUN_JUDGED_ALIVE,
  PENDING_ROW_RUN_LATCHED,
  PENDING_ROW_RUN_LEFT_LIVE,
  PENDING_ROW_RUN_MARKED_MISSING,
  PENDING_ROW_RUN_NOT_JUDGED,
  PENDING_ROW_RUN_REFUSED,
  STUCK_LAUNCH_ABORT_KILL_FAILED,
  STUCK_LAUNCH_ABORT_KILL_LATCHED,
  STUCK_LAUNCH_ABORT_KILL_STOPPED,
  STUCK_LAUNCH_ABORT_KILL_SUCCEEDED,
  STUCK_LAUNCH_ABORT_KILL_TRY_LATER,
  STUCK_LAUNCH_ABORT_SEQUENCE_NOT_STARTED,
  STUCK_LAUNCH_ABORT_SEQUENCE_STARTED,
  STUCK_LAUNCH_POST_FAILED,
  createStuckLaunchAbort,
  describePendingRowRuleAnswer,
  postStuckLaunchHeld,
  postStuckLaunchRelaunching,
  type StuckLaunchAbortEpisodes,
  type StuckLaunchAbortKillAnswer,
  type StuckLaunchAbortSequenceStart,
  type PendingRowRule,
  type PendingRowRuleAnswer,
  type PendingRowRuleDeps,
  type PendingRowRuleGet,
  type PendingRowRuleRow,
  type PendingRowRunPlacement,
  type StuckLaunchPostEpisodes,
  PENDING_ROW_NO_LAUNCH_START,
  PENDING_ROW_NOT_COVERED,
  PENDING_ROW_REASON_CONFIG_DIR_MISMATCH,
  PENDING_ROW_REASON_TAG_PROMPT_MISSING,
  PENDING_ROW_REASON_CONFIG_DIR_UNRESOLVED,
  PENDING_ROW_REASON_CWD_MISMATCH,
  PENDING_ROW_REASON_CWD_UNRESOLVED,
  PENDING_ROW_REASON_RETIRED_OLD_LIFE,
  PENDING_ROW_UNDECIDED,
  decidePendingRowCover,
  describeLaunchStartForLog,
  endStuckLaunchEpisode,
  isLaunchStartInWindow,
  isStuckLaunchEpisodeEndState,
  launchStartInstantOf,
  parseLaunchStart,
  stuckLaunchEndRowLiveReason,
  type LaunchCallWindow,
  type PendingRowCover,
  type PendingRowFields,
  type PendingRowNotCoveredReason,
  type PendingRowUndecidedReason,
} from './pending-row.ts'
import type { PersonaSerialize } from './persona-serializer.ts'
import { isDryRun } from './tokens.ts'
import {
  DIALOG_READY_TIMEOUT_MS,
  adGraceMsInEffect,
  adLaunchBoundMsInEffect,
  readAdDisableAskUser,
  type NeverEarlyWaitClock,
} from './ad-settings.ts'
import { startupSummaryEnding, type StartupSummaryEndingCounts } from './startup-summary-ending.ts'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve as resolvePath } from 'node:path'

export const STARTUP_ERROR_SPAWN_FAILED = 'spawn-failed'
export const ESCALATE_DEAD_REPROBE_DECIDES = "sweeping and escalating (escalate-dead); the restart path's re-probe decides"



























// Type only: the held-directory answer session admission takes; nothing of
// the registry is loaded here.
















// Import cycle with jsonl-persistence-check.ts: use these imports only inside functions, never at module top level.






// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Live states (agent-director Spawn state machine), kept in
 * `src/liveness-reading.ts` beside the liveness readings and
 * re-exported here.
 */
export { AGENT_DIRECTOR_LIVE_STATES }


export { DIALOG_READY_TIMEOUT_MS }

/**
 * Persona reference for log lines and startup-error messages:
 * the name JSON-quoted with the key beside it.
 */
function personaRef(persona: Pick<Persona, 'name' | 'key'>): string {
  return renderPersonaRef(persona.name, persona.key)
}

/** Log reference for a persona when only its key is in scope. */
function keyRef(key: string): string {
  return `persona=${key}`
}

/**
 * Thrown by `personaConfigDirLabelValue` for a claude_config_dir that cannot
 * be resolved to a real path: there is no lexical fallback, so
 * such a directory has no `config_dir` label. Carries the configured
 * directory (tilde-expanded, absolute) and the errno code; never a token.
 */
export class ConfigDirUnresolvableError extends Error {
  constructor(
    readonly path: string,
    readonly code: string,
  ) {
    super(`claude_config_dir ${JSON.stringify(path)} cannot be resolved to a real path (${code})`)
    this.name = 'ConfigDirUnresolvableError'
  }
}

/**
 * A `config_dir` label for a selected, absolute Agent Folder, or why there
 * is none. Uses the spawn's strict-realpath and label-hash derivation.
 */
function strictConfigDirLabel(
  path: string,
  home: string,
  fs: Partial<StrictRealPathFs> | undefined,
): { label: string } | { path: string; code: string } {
  const resolution = resolveRealPathStrict(path, fs)
  return resolution.resolved ? { label: configDirLabelValue(resolution.path, home) } : { path, code: resolution.code }
}

/**
 * Value of a persona's `config_dir` label: the 12-hex hash of the REAL path
 * of its effective claude_config_dir. An absent
 * directory means `<home>/.claude`. The directory is tilde-expanded and
 * resolved against `home`, then real-pathed with `resolveRealPathStrict`, so
 * a symlink and its target give the same label, and a directory not created
 * yet gives the label of the real path it will have (its nearest existing
 * ancestor's real path plus the rest). There is no lexical fallback: a directory that cannot be resolved (a symlink on its path pointing
 * to nothing, an unmounted drive, a dropped mount) throws
 * `ConfigDirUnresolvableError`. `configDirLabelValue` alone hashes
 * lexically; this uses the same strict-realpath and hash derivation as
 * spawns and later label comparisons (the launch checks the directory first, `checkLaunchConfigDir`, and
 * `compareRowToPersona` reports it as unresolved rather than throwing).
 *
 * @param configDir  The persona's effective claude_config_dir, as configured.
 * @param home       Home directory; defaults to the OS home, read at call time.
 * @param fs         Realpath and lstat overrides; default the real file system.
 */
export function personaConfigDirLabelValue(
  configDir?: string,
  home: string = homedir(),
  fs?: Partial<StrictRealPathFs>,
): string {
  const result = strictConfigDirLabel(resolveClaudeConfigDir(configDir, home), home, fs)
  if ('label' in result) return result.label
  throw new ConfigDirUnresolvableError(result.path, result.code)
}

/** Label-map key of the `config_dir=<hash>` label (`config_dir`). */
const CONFIG_DIR_LABEL_KEY = CONFIG_DIR_LABEL_PREFIX.slice(0, -1)

/** How an agent-director row compares with a persona. */
export interface RowPersonaComparison {
  /** the current tag prompt and launch contract. */
  tagPrompt: boolean
  /** The row's `cwd` and the persona's working_directory have the same real path. */
  cwdMatches: boolean
  /**
   * The persona's working_directory resolved to a real path. When it did not
   * (missing, not searchable, a dangling symlink), `cwdMatches` is only the
   * lexical comparison.
   */
  workingDirectoryResolved: boolean
  /**
   * The `cwd` condition cannot be evaluated now: the persona's
   * working_directory has no real path AND the row's `cwd` has none either
   * (absent, missing, a dangling symlink's old target) or equals the
   * configured working_directory lexically. The start sweep and the collision
   * ladder never act on such a row on `cwd` grounds. A row whose `cwd`
   * resolves to an existing directory elsewhere is not deferred: it is a
   * `cwd` mismatch even while the working directory is missing, so a persona
   * never adopts a directory another persona may now own.
   */
  cwdCheckDeferred: boolean
  /**
   * The row's own `agent` against the persona's Agent, through the
   * profiles' comparison (`compareRowAgent`): `match`, `different` (an
   * identifiable Row Agent, supported or not) or `unreadable` (absent, not a
   * string, empty). The `config_dir`, Start Values and MCP URL comparisons
   * below are made only on `match`; otherwise each is inapplicable (no
   * verdict), never a match or a mismatch.
   */
  agentComparison: RowAgentComparison
  /**
   * The persona's Agent Folder resolved to a real path (or to
   * the one it will have once created; `resolveRealPathStrict`). When it did
   * not (false), there is no `config_dir` verdict: `configDirMatches` and
   * `expectedConfigDirLabel` are undefined, and a caller keeps the row rather
   * than treat it as a mismatch. Undefined when the comparison does not apply
   * (the Agents do not match), which is not a folder that failed to resolve.
   */
  configDirResolved: boolean | undefined
  /**
   * The row carries a `config_dir` label equal to `expectedConfigDirLabel`;
   * undefined (no verdict) when the directory is unresolvable or the
   * comparison does not apply. Check `configDirResolved` before acting on it.
   */
  configDirMatches: boolean | undefined
  /** The row's `config_dir` label value; undefined when the label is absent. */
  configDirLabel: string | undefined
  /**
   * The `config_dir` label a spawn of the persona carries now
   * (`personaConfigDirLabelValue`); undefined when the directory is
   * unresolvable or the comparison does not apply, since no label is ever
   * derived from its lexical path.
   */
  expectedConfigDirLabel: string | undefined
  /**
   * The Start Values whose row label differs from the persona's value,
   * `model` before `effort`; empty when none do; undefined when the
   * comparison does not apply (the Agents do not match). Read by the Resume
   * Decisions only, never by the pending-row rule.
   */
  startValuesDiffering: readonly StartLabelKey[] | undefined
  /**
   * The Bot MCP URL comparison applies: the Agents match and the matched
   * profile starts a new conversation on a Bot MCP URL change
   * (`mcpUrlChangeStartsNewConversation`). False for every other row.
   */
  mcpUrlApplies: boolean
  /**
   * Where it applies, whether the row's `mcp_url` label equals the label of
   * the Bot MCP URL the running server settings give
   * (`botMcpUrlLabelValue(botMcpUrl(...))`, as the spawn writes it): false
   * for a missing or different label. Undefined when it does not apply, and
   * when it applies but the caller gave no running settings: no verdict,
   * which never permits a resume (`mcpUrlDiffers`).
   */
  mcpUrlMatches: boolean | undefined
}

/**
 * The running server settings a Launch decision compares the Bot MCP URL
 * against: the bind address and port the server listens on now (the
 * configuration a launch at that site spawns with, start-time values kept
 * by `configInEffect`), never a confirmed edit not yet started.
 */
export type BotMcpUrlComparisonContext = Pick<PersonaConfig, 'bind' | 'port'>

/** What a reading showed of a row's Agent against the persona's (`RowAgentComparison`'s kind). */
export type RowAgentKind = RowAgentComparison['kind']

/**
 * Whether `comparison`'s Bot MCP URL keeps a resume from being made: the
 * comparison applies and the row's label was not shown to match (missing,
 * different, or not compared for want of running settings). Pure.
 */
export function mcpUrlDiffers(comparison: Pick<RowPersonaComparison, 'mcpUrlApplies' | 'mcpUrlMatches'>): boolean {
  return comparison.mcpUrlApplies && comparison.mcpUrlMatches !== true
}

/**
 * `compareRowToPersona`'s `cwd` facts alone (`cwdMatches`,
 * `workingDirectoryResolved`, `cwdCheckDeferred`, as described there), for a
 * guard that needs no other comparison. Side-effect free.
 */
export function compareRowCwd(
  row: { cwd?: string },
  persona: Pick<Persona, 'working_directory'>,
  realpath: (path: string) => string = realpathSync,
): Pick<RowPersonaComparison, 'cwdMatches' | 'workingDirectoryResolved' | 'cwdCheckDeferred'> {
  const workingDirectory = tryResolveRealPath(persona.working_directory, realpath)
  const configuredLexical = resolvePath(persona.working_directory)
  const rowCwdReal = row.cwd ? tryResolveRealPath(row.cwd, realpath) : undefined
  const cwdMatches = !!row.cwd && (rowCwdReal ?? resolvePath(row.cwd)) === (workingDirectory ?? configuredLexical)
  const cwdCheckDeferred =
    workingDirectory === undefined &&
    (rowCwdReal === undefined || resolvePath(row.cwd!) === configuredLexical)
  return { cwdMatches, workingDirectoryResolved: workingDirectory !== undefined, cwdCheckDeferred }
}

/**
 * Compare an agent-director row with a persona. The
 * one place a row's `cwd` is compared with a persona's working directory,
 * a row's `config_dir` label with the persona's current Agent Folder
 * and its Start Labels with the persona's `model` and
 * `effort`; the collision ladder's `cwd` guard, its pre-resume
 * `config_dir` and Start Values guards and the start sweep's `cwd`
 * condition all use it. Side-effect free.
 *
 * - `cwdMatches`: `resolveRealPath` on both sides (a symlink to the working
 *   directory matches). A row with no `cwd` never matches.
 * - `workingDirectoryResolved`: the persona's working directory has a real
 *   path (`tryResolveRealPath`).
 * - `cwdCheckDeferred`: the working directory has no real path and the row's
 *   `cwd` has none either or equals the configured path lexically. Callers
 *   skip the `cwd` condition for such a row rather than act on the lexical
 * comparison; a row whose `cwd` resolves to an existing
 *   directory is compared as usual and so mismatches.
 * - `agentComparison`: the row's own `agent` field against the persona's
 *   Agent (`compareRowAgent`), never inferred from labels, template,
 *   environment, transcript or the configured Agent. The four comparisons
 *   below are made only when it is `match`; otherwise each answers no
 *   verdict (`configDirResolved`, `configDirMatches`,
 *   `expectedConfigDirLabel`, `startValuesDiffering` and `mcpUrlMatches`
 *   undefined, `mcpUrlApplies` false), and nothing is resolved or hashed.
 * - `configDirResolved`: the persona's Agent Folder has a real
 * path (`resolveRealPathStrict`, no lexical fallback).
 * - `configDirMatches`: the row's `config_dir` label is present and equals
 *   the hash of the strict real path of `resolvePersonaAgentFolder(persona, home)`,
 *   the value the spawn writes; undefined when the directory is unresolvable.
 * - `startValuesDiffering`: for `model` and `effort`, from `row.labels`
 *   only, the key differs when exactly one of the row's Start Label and the
 *   persona's value is present, or both are and the label is not the
 *   value's derivation (`modelLabelValue`, `effortLabelValue`; exact, so
 *   another spelling of the same model differs). A row with neither label
 *   (an earlier release's, or a persona's that set neither) differs on
 *   exactly the keys the persona sets.
 * - `mcpUrlApplies` / `mcpUrlMatches`: for a profile that starts a new
 *   conversation on a Bot MCP URL change, the row's `mcp_url` label against
 *   `botMcpUrlLabelValue(botMcpUrl(urlContext))`, the label the spawn
 *   writes; a missing label differs. With no `urlContext` there is no verdict.
 *   A profile that does not compare it ignores an absent or stray label.
 *
 * @param row          The row's `cwd`, `labels` and `agent` (from `get` or
 *   `list`), the `agent` as read, even when absent.
 * @param persona      The resolved persona.
 * @param home         Home directory for the Agent Folder default; defaults
 *   to the OS home, read at call time.
 * @param realpath     Realpath function; defaults to `fs.realpathSync`.
 * @param configDirFs  Realpath and lstat for the Agent Folder; default
 *   `realpath` and the real `lstat`.
 * @param urlContext   The running server settings a Launch decision compares
 *   the Bot MCP URL against (`BotMcpUrlComparisonContext`); absent for a
 *   caller that compares no URL (the start sweep, the pending-row cover).
 */
export function compareRowToPersona(
  row: { cwd?: string; labels?: Record<string, string>; agent: unknown },
  persona: Pick<Persona, 'working_directory'> & SupportedPersonaAgentFields,
  home: string = homedir(),
  realpath: (path: string) => string = realpathSync,
  configDirFs: Partial<StrictRealPathFs> = { realpath },
  urlContext?: BotMcpUrlComparisonContext,
): RowPersonaComparison {
  const { cwdMatches, workingDirectoryResolved, cwdCheckDeferred } = compareRowCwd(row, persona, realpath)
  const configDirLabel = row.labels?.[CONFIG_DIR_LABEL_KEY]
  const agentComparison = compareRowAgent(row.agent, persona.agent)
  const independent = {
    tagPrompt: row.labels?.tag_prompt === '1',
    cwdMatches,
    workingDirectoryResolved,
    cwdCheckDeferred,
    agentComparison,
    configDirLabel,
  }
  if (agentComparison.kind !== ROW_AGENT_MATCH) {
    return {
      ...independent,
      configDirResolved: undefined,
      configDirMatches: undefined,
      expectedConfigDirLabel: undefined,
      startValuesDiffering: undefined,
      mcpUrlApplies: false,
      mcpUrlMatches: undefined,
    }
  }
  const expected = strictConfigDirLabel(resolvePersonaAgentFolder(persona, home), home, configDirFs)
  const expectedConfigDirLabel = 'label' in expected ? expected.label : undefined
  const mcpUrlApplies = agentProfileFor(agentComparison.configuredAgent).mcpUrlChangeStartsNewConversation
  return {
    ...independent,
    configDirResolved: expectedConfigDirLabel !== undefined,
    configDirMatches:
      expectedConfigDirLabel === undefined ? undefined : configDirLabel !== undefined && configDirLabel === expectedConfigDirLabel,
    expectedConfigDirLabel,
    startValuesDiffering: startValuesDifferingOf(row.labels, persona),
    mcpUrlApplies,
    mcpUrlMatches: mcpUrlApplies && urlContext !== undefined
      ? row.labels?.[BOT_MCP_URL_LABEL_KEY] === botMcpUrlLabelValue(botMcpUrl(urlContext))
      : undefined,
  }
}

/** `compareRowToPersona`'s `startValuesDiffering`: the Start Label keys that differ, `model` before `effort`. Pure. */
function startValuesDifferingOf(labels: Record<string, string> | undefined, persona: Pick<Persona, 'model' | 'effort'>): StartLabelKey[] {
  const differing: StartLabelKey[] = []
  if (startLabelDiffers(labels?.[MODEL_LABEL_KEY], persona.model, modelLabelValue)) differing.push(MODEL_LABEL_KEY)
  if (startLabelDiffers(labels?.[EFFORT_LABEL_KEY], persona.effort, effortLabelValue)) differing.push(EFFORT_LABEL_KEY)
  return differing
}

/** Whether a row's Start Label `label` differs from the persona's `value`: exactly one is present, or the label is not `derive(value)`. Pure. */
function startLabelDiffers(label: string | undefined, value: string | undefined, derive: (value: string) => string): boolean {
  if (label === undefined || value === undefined) return (label === undefined) !== (value === undefined)
  return label !== derive(value)
}

// ---------------------------------------------------------------------------
// Persona notices — spawn failure, restart cap, transcript loss
// ---------------------------------------------------------------------------

/**
 * The one sink every session-manager notice goes through. Production installs
 * the per-persona notifier's `notify` (`src/persona-notifier.ts`), which
 * posts to the persona's destination under its identity, adds the persona
 * reference, holds a notice until the persona's client is validated, and
 * logs instead of posting in dry run.
 */
let noticeSink: PersonaNotify | undefined

/**
 * Install the notice sink, or clear it by passing undefined. With no sink
 * installed (unit tests, the integration driver) a notice is logged, never
 * posted, and never throws.
 */
export function setSessionNotifier(notify: PersonaNotify | undefined): void {
  noticeSink = notify
}

/** Send one notice body for persona `key` through the installed sink. Never throws. */
function sendPersonaNotice(key: string, text: string, options?: PersonaNoticeOptions): void {
  if (!noticeSink) {
    console.error(`[slack] session-manager: no notifier installed — notice for ${keyRef(key)} not posted: ${firstNoticeLine(text)}`)
    return
  }
  notifySafely(noticeSink, key, text, options, (err) => {
    console.error(`[slack] session-manager: notifier failed for ${keyRef(key)}: ${describeThrownValue(err)}`)
  })
}

/**
 * The error label of a spawn-failure notice: the typed error's `errName` when
 * it is a short identifier, else `describeThrownValueWithoutStack` of the
 * error without its `message="…"` field (which holds the description,
 * prefixed by the unchecked `errName`), so no stack frame reaches Slack. The
 * notice shows the description itself, once, after the label.
 */
function spawnFailureLabel(error: AgentDirectorError): string {
  if (isSafeIdentifier(error.errName)) return error.errName
  return withoutMessageField(describeThrownValueWithoutStack(error), describeLogMessage(error.message))
}

/** `description` without its ` message="…"` field `messageField` (as `describeLogMessage` renders it); unchanged when that is empty. Pure. */
function withoutMessageField(description: string, messageField: string): string {
  return messageField === '' ? description : description.replace(` ${messageField}`, '')
}

/**
 * The spawn-failure notice's body: the error label, agent-director's
 * description as quotes one (`renderLogMessageText`: redacted, on
 * one line, capped at `MAX_LOGGED_MESSAGE_LENGTH` characters; then escaped
 * once for Slack, `escapeSlackControlCharacters`) and the remediation hint:
 *
 *   Spawn failure:
 *     Error: `<label>` — <description>
 *     Remediation: <hint>
 *
 * Pure; never throws.
 */
export function spawnFailureNoticeText(error: AgentDirectorError): string {
  return (
    `Spawn failure:\n` +
    `  Error: \`${spawnFailureLabel(error)}\` — ${escapeSlackControlCharacters(renderLogMessageText(error.errDescription))}\n` +
    `  Remediation: ${remediationHint(error)}`
  )
}

/**
 * Raise a spawn-failure notice for persona `key` ({@link spawnFailureNoticeText}).
 * When a startup notice's post fails, the `spawn-failure-post` startup error
 * is recorded; outside startup the failure is logged.
 *
 * Its callers: a launch's `ErrTmuxSessionCreate` (a plain spawn's
 * `plainSpawnFailedAt`, a reuse spawn's `reuseSpawnFailedAt`, a `resume`'s
 * `resumeFailedAt`), a `resume`'s error with no row of its own
 * (`resumeFailedAt`), and the restart cap (`notifyRestartCapReached`). A
 * collision (`ErrInstanceIdCollision`) never reaches it: a
 * plain spawn's goes to get-then-act (`plainSpawnOutcomeAt`), a reuse
 * spawn's to its collided answer (`reuseSpawnFailedAt`), and a `resume`'s
 * to the collision cause's retry (`resumeCollisionAt`).
 */
export function notifySpawnFailure(key: string, error: AgentDirectorError, isStartup = true): void {
  const ref = keyRef(key)
  sendPersonaNotice(key, spawnFailureNoticeText(error), {
    onPostFailure: (failure) => {
      // Token-safe cause: a Slack rejection can carry secrets, so only the
      // describer's output (type, code, redacted message, frames) reaches
      // stderr and the log file.
      // A failed DM open names the step and its code.
      const cause = describeDestinationFailureCause(failure)
      if (isStartup) {
        recordStartupError('spawn-failure-post', `failed to post spawn failure for ${ref}`, cause)
      } else {
        console.error(`[slack] spawn-failure-post: failed to post spawn failure for ${ref}: ${cause}`)
      }
    },
  })
}

/** The `ErrSpawnCapReached` value the restart-cap notice carries. */
function restartCapReachedError(): ErrSpawnCapReached {
  return new ErrSpawnCapReached(
    `${RESTART_FAILURE_CAP} consecutive session-launch failures — automatic restarts suspended`,
  )
}

/**
 * The restart-cap notice body (`notifyRestartCapReached`): the spawn-failure
 * notice for CSCB's own `ErrSpawnCapReached`. Pure; exported for the notice
 * catalogue.
 */
export function restartCapReachedNoticeText(): string {
  return spawnFailureNoticeText(restartCapReachedError())
}

/**
 * Raise the restart-cap notice for persona `key` (restart.ts `onCapReached`):
 * a non-startup spawn-failure notice carrying `ErrSpawnCapReached`, whose
 * remediation says automatic restarts are suspended for this persona.
 */
export function notifyRestartCapReached(key: string): void {
  notifySpawnFailure(key, restartCapReachedError(), false)
}

/** The result a launch or recovery site answers for a refusal: `failed`, which the launch answers as `retrying` when the timer was armed (`retryingWhenArmed`). */
type RefusedSiteResult = { key: string; action: 'failed' | 'deferred' }

/** A site's latched result: the persona latched, and nothing more is called for it. */
type LatchedSiteResult = { key: string; action: 'latched' | 'deferred' }

/**
 * the one handling of a refusal at
 * the launch and recovery sites. `err` was thrown by an agent-director call
 * made with `verb` for persona `key`. It is a refusal when the arming
 * predicate (`unavailableRetryCauseFor`, which classifies by class through
 * `src/ad-error-class.ts`) answers a cause for it: UNAVAILABLE from any verb
 * (`ErrTmuxKillFailed` included), ENVIRONMENT (`ErrTmuxNotAvailable`) from
 * any verb (`kill` included: nothing is killed, deleted or respawned because
 * of it), CONFIG (`ErrConfigMalformed`) from any verb (CONFIG row:
 * no action, nothing counted, never 'dead'; the wrapper has already raised
 * the `ad-config-malformed` outage), UNCLASSIFIED from any verb (
 * UNCLASSIFIED row and "No step follows"; an
 * `ErrInternal` other than an unusable recorded name, a store-open name,
 * `ErrSystemInstallDisappeared`, whose wrapper has raised `ad-unreachable`,
 * or any name CSCB gives no handling; the reporting point has reported it to
 * the persona's unclassified-error episode), and from a `status`, `get` or
 * `list` any error but `ErrSpawnNotFound` and an UNUSABLE NAME answer.
 * The same rule arms the retry timer, so the site's decision and the arming
 * decision cannot drift apart.
 *
 * For a refusal it logs one line (`site` is the log prefix, `what` names the
 * call) and answers `{ key, action: 'failed' }`: no spawn-failure notice, no
 * `spawn-failed` startup-errors entry, and the caller calls nothing more.
 * The launch turns it into `retrying` (`retryingWhenArmed`) only when the
 * attempt's last error armed a timer. Answers `undefined` for any other
 * value, which the site handles as before. Never throws.
 */
function refusalAt(
  key: string,
  err: unknown,
  verb: AdVerb,
  site: string,
  what: string,
  ref: string,
): RefusedSiteResult | undefined {
  if (err instanceof PersonaEligibilityChanged || !personaEligibleNow(key)) return { key, action: 'deferred' }
  if (unavailableRetryCauseFor(err, verb) === undefined) return undefined
  logRefusal(site, what, ref, describeAdFailureForLog(err))
  return { key, action: 'failed' }
}

/** The one refusal line: `described` is a redacting describer's output, never the error. */
function logRefusal(site: string, what: string, ref: string, described: string): void {
  console.error(
    `[slack] ${site}: ${what} refused for ${ref}: ${described} — no spawn-failure notice; nothing more is called`,
  )
}

// ---------------------------------------------------------------------------
// The latch
// ---------------------------------------------------------------------------


export type SessionConflictLatch = Pick<ConflictLatch, 'isLatched' | 'record' | 'set' | 'setFromConflict'> &
  Partial<Pick<ConflictLatch, 'addSetObserver'>>

/**
 * The installed latch. Production installs the server's one latch
 * (`createConflictLatch`, built in `main()`) before the start pass. With none
 * installed (unit tests, the integration driver) no persona is latched, so no
 * launch is held back, and a CONFLICT at a ladder spawn or resume still takes
 * the CONFLICT row's no-action path and answers `latched` (`conflictAt`), as
 * does a CONFLICT at the shared read-pane (`readPersonaOwnPane`), an
 * UNUSABLE NAME answer at any site that latches on it
 * (`unusableNameAt`, `readPersonaOwnRow`, `applyOwnRowStatusStep`,
 * `readPersonaOwnPane`), and a latch decision of the row-read rule at an
 * own-row read (`readPersonaOwnRow`, `applyOwnRowStatusStep`: a `pending`
 * row with no launch start, or a latching note) when a configured-persona
 * query counts the key.
 */
let conflictLatch: SessionConflictLatch | undefined

export function setConflictLatch(latch: SessionConflictLatch | undefined): void {
  conflictLatch = latch
  syncSequenceLatchObserver()
}

const LATCH_CASE_UNKNOWN = 'unknown'

/**
 * The latched gate's line: a launch skipped for a
 * latched persona, `head` the site's prefix (`[slack] spawnForPersona:`, or
 * the live-row sequence's), `failure` the latch query's failure when it threw
 * (taken as latched). Pure.
 *
 * <head> not launching <ref> — it is latched (case=<case>); no agent-director call
 * <head> not launching <ref> — <failure> — taken as latched (case=<case>); no agent-director call
 */
export function latchedLaunchSkipLine(head: string, ref: string, latchCase: string, failure?: string): string {
  const why = failure === undefined ? 'it is latched' : `${failure} — taken as latched`
  return `${head} not launching ${ref} — ${why} (case=${latchCase}); no agent-director call`
}

/**
 * What the latched gate (`spawnForPersona`) read of persona
 * `key`'s latch: `undefined` when no latch is installed or the latch answers
 * not latched; otherwise the case to log (the record's, or
 * `LATCH_CASE_UNKNOWN` when the record cannot be read) and, when a latch
 * query threw, `describeThrownValue` of what it threw.
 */
interface LatchGateReading {
  readonly latchCase: string
  readonly failure?: string
}

/**
 * Read persona `key`'s latch for the latched gate (`LatchGateReading`). Fails
 * safe: an `isLatched` that throws counts as latched (case unknown), and so
 * does a latched persona whose `record` throws or answers nothing. A call
 * that carries the latch re-check's permit (`holdsLatchRecheckPermit`: the
 * re-check's own run of the restart path's decision, until its first
 * refusal) reads not latched, so it passes this gate and every stop built
 * on it (`personaLatchedNow`); no other caller does.
 * Logs nothing (the gate logs one line); never throws.
 */
function latchGateReadingOf(key: string): LatchGateReading | undefined {
  const latch = conflictLatch
  if (latch === undefined) return undefined
  let latched: boolean
  try {
    latched = latch.isLatched(key) === true
  } catch (err) {
    return { latchCase: LATCH_CASE_UNKNOWN, failure: `the latched query failed: ${describeThrownValue(err)}` }
  }
  if (!latched) return undefined
  // the re-check's own run of the restart path's
  // decision passes every latched gate while its permit holds.
  if (holdsLatchRecheckPermit(key)) return undefined
  try {
    const record: ConflictLatchRecord | undefined = latch.record(key)
    return { latchCase: record?.latchCase ?? LATCH_CASE_UNKNOWN }
  } catch (err) {
    return { latchCase: LATCH_CASE_UNKNOWN, failure: `its latch record could not be read: ${describeThrownValue(err)}` }
  }
}

// ---------------------------------------------------------------------------
// The ErrInvalidFlags hold
// ---------------------------------------------------------------------------

/**
 * What the session manager uses of the server's one `ErrInvalidFlags` hold
 * (`src/invalid-flags-hold.ts`): `set` at a reuse spawn's `ErrInvalidFlags`
 * whose immediate re-check did not stop the server (`reuseSpawnFailedAt`),
 * and `isHeld` at every launch entry (`spawnForPersona`, the sequence start
 * entry and the sequence-launch entry).
 */
export type SessionInvalidFlagsHold = Pick<InvalidFlagsHold, 'set' | 'isHeld'>

/**
 * The installed hold. Production installs the server's one hold
 * (`createInvalidFlagsHold`, built in `main()`) before the start pass. With
 * none installed (unit tests, the integration driver) no persona is held, so
 * no launch is held back, and a reuse spawn's `ErrInvalidFlags` whose
 * re-check did not stop the server still answers `held` with one line saying
 * that no hold is installed.
 */
let invalidFlagsHold: SessionInvalidFlagsHold | undefined

/**
 * Install the server's `ErrInvalidFlags` hold (production: `main()`; the
 * recovery harness installs its own the same way), or remove it with
 * undefined.
 */
export function setInvalidFlagsHold(hold: SessionInvalidFlagsHold | undefined): void {
  invalidFlagsHold = hold
}

/** Test-only seam: remove the installed hold. */
export function _resetInvalidFlagsHold(): void {
  invalidFlagsHold = undefined
}

/**
 * What a launch entry's held gate read of persona `key`:
 * `undefined` when no hold is installed or `isHeld` answers anything but
 * exactly `true`; otherwise held, with `failure`, `describeThrownValue` of
 * what `isHeld` threw, when it threw (fail safe: a query that throws counts
 * as held). Logs nothing; never throws.
 */
function heldGateReadingOf(key: string): { readonly failure?: string } | undefined {
  const hold = invalidFlagsHold
  if (hold === undefined) return undefined
  try {
    return hold.isHeld(key) === true ? {} : undefined
  } catch (err) {
    return { failure: describeThrownValue(err) }
  }
}

/**
 * The held gate of the launch entries: when persona `key` is
 * held on `ErrInvalidFlags` (a held query that throws counts as held) and is
 * not latched (the latched gate answers for a latched one), log one line
 * (`invalidFlagsHeldNoLaunchLine`) and answer the `held` result: no
 * agent-director call, no record
 * written, nothing armed and nothing counted. Otherwise undefined.
 */
function heldResult(key: string, ref: string, site: string): SpawnPersonaResult | undefined {
  const held = heldGateReadingOf(key)
  if (held === undefined || latchGateReadingOf(key) !== undefined) return undefined
  return heldAnswer(key, ref, site, held)
}

/**
 * A held gate's answer for persona `key` at `site` once its held query read
 * it held (`held`, from `heldGateReadingOf`): one line
 * (`invalidFlagsHeldNoLaunchLine`, with the held query's failure when it
 * threw) and the `held` result. Never throws.
 */
function heldAnswer(key: string, ref: string, site: string, held: { readonly failure?: string }): SpawnPersonaResult {
  const line = invalidFlagsHeldNoLaunchLine(site, ref)
  console.error(held.failure === undefined ? line : `${line} (the held query failed: ${held.failure} — taken as held)`)
  return { key, action: 'held' }
}

/**
 * The row state a launch site last read before its refused call: the state read, or no row (the read answered `ErrSpawnNotFound`).
 * `NOTHING_READ` when the path read nothing before it (the first spawn):
 * the CONFLICT row then makes the one latch-time
 * `status` read (`latchTimeRowState`). A state is never re-read after a
 * write the path made since (a delete, a kill, a sweep): only the last read
 * counts.
 */
type LastRowRead = LatchRowState | typeof NOTHING_READ

/** The path read nothing of the row before its refused call (`LastRowRead`). */
const NOTHING_READ = undefined

/**
 * What the latch-time `status` read gave (`latchTimeRowState`): the row
 * state to record, or `latched` when the persona is latched once the read is
 * done (the read itself latched it, or it latched elsewhere meanwhile), with
 * the latch line's outcome text saying which.
 */
type LatchTimeRead = { readonly rowState: LatchRowState } | { readonly latched: true; readonly outcome: string } | { readonly skipped: true }

/**
 * The latch-time `status` read, for a CONFLICT or an
 * UNUSABLE NAME at a site whose path read nothing before the refused call:
 * one read of persona `key`'s row through the shared own-row `status` read
 * (`readPersonaOwnRowStatus`), inside the launch attempt (so its UNAVAILABLE
 * or read error arms the persona's retry timer and its UNCLASSIFIED answer
 * opens the unclassified-error episode, which the latch's holds then stop
 * and end). The state read; no row for `ErrSpawnNotFound`; unreadable for
 * any other error, which counts as live. A read that itself latched the
 * persona (its own UNUSABLE NAME answer, recorded unreadable, or its own
 * row-read rule: the persona's own row reading `pending` with no launch
 * start) answers `latched`: that latch stands alone, the
 * caller sets nothing more (no CONFLICT or UNUSABLE NAME case on top, so
 * the persona gets that latch's one post for a launch start not
 * recorded), and no further read is made. A persona latched elsewhere while
 * the read was awaited (`personaLatchedNow`, the health
 * tick reads even while a launch is in flight) answers `latched`
 * the same way, whatever the read gave: that latch stands, and no second
 * case or post is set on top of it. `site` names the path that met the
 * refusal in the read's own lines. Logs nothing of its own; never throws.
 */
async function latchTimeRowState(key: string, site: string): Promise<LatchTimeRead> {
  const read = await readPersonaOwnRowStatus(key, { site, what: 'latch-time status read' })
  if (read.kind === OWN_ROW_STATUS_SKIPPED) return { skipped: true }
  if (read.kind === OWN_ROW_STATUS_LATCHED) return { latched: true, outcome: LATCH_TIME_READ_LATCHED }
  if (personaLatchedNow(key)) return { latched: true, outcome: LATCH_TIME_READ_LATCHED_ELSEWHERE }
  switch (read.kind) {
    case OWN_ROW_STATUS_STATE:
      return { rowState: latchRowStateRead(read.state) }
    case OWN_ROW_STATUS_ABSENT:
      return { rowState: LATCH_ROW_STATE_NO_ROW }
    case OWN_ROW_STATUS_REFUSED:
      return { rowState: LATCH_ROW_STATE_UNREADABLE }
  }
}

/**
 * The row state to record for a latch met by a call whose path last read
 * `lastRead`: `lastRead` itself, or, when the path read nothing
 * (`NOTHING_READ`), the one latch-time `status` read (`latchTimeRowState`),
 * its lines prefixed `site`; inside a latch re-check of a latched persona,
 * no read: the state the re-check last read.
 */
async function recordedRowState(key: string, lastRead: LastRowRead, site: string): Promise<LatchTimeRead> {
  if (lastRead !== NOTHING_READ) return { rowState: lastRead }
  // inside a latch re-check of a latched persona a
  // refusal makes no latch-time read: the state the re-check last read is
  // the state the relatch records, and no further call follows.
  const recheck = latchRecheckRoundScopeOf(key)
  if (recheck !== undefined && isInsideLatchRecheck(key)) return { rowState: recheck.lastRead }
  return latchTimeRowState(key, site)
}

/** The latch line's outcome when the latch-time `status` read latched the persona itself. */
const LATCH_TIME_READ_LATCHED = 'the latch-time status read latched the persona, so that latch stands'

/** The latch line's outcome when the persona latched elsewhere while the latch-time `status` read was awaited. */
const LATCH_TIME_READ_LATCHED_ELSEWHERE =
  'the persona was latched elsewhere during the latch-time status read, so that latch stands'

/**
 * the CONFLICT row of the ladder's
 * refusal handling, at every spawn and `resume` the collision ladder makes
 * and at the reuse spawn. `err` was thrown by that call for persona `key`. It is the row's only when
 * the classifier (`classifyAdError`, by class) answers CONFLICT
 * (`ErrTmuxSessionConflict`); for any other value it answers `undefined`
 * and the site goes on as before.
 *
 * For a CONFLICT it latches the persona through the installed latch's
 * `setFromConflict` with
 * `operation` (a plain spawn, a `resume` or the reuse spawn) and the row
 * state: `lastRead`,
 * the state the path last read before the refused call, or, when it read
 * nothing (`NOTHING_READ`), exactly one latch-time `status` read
 * (`latchTimeRowState`; when that read latched the persona itself, its latch
 * stands and nothing more is set). The latch's set observers then run, holds
 * before the notice (`main()`). Then it logs one line (`what` names the
 * call) saying the persona latched, or, when `setFromConflict` threw, that
 * latching it failed and what it threw. It answers `latched`: no
 * spawn-failure notice, no `spawn-failed` entry, nothing counted, and the
 * caller kills, deletes and launches nothing more. With no latch installed
 * it makes no read, sets nothing, logs the one line saying so, and still
 * answers `latched`. For a persona no longer in the applied configuration
 * and outside its open teardown window (`latchEntryConfigured`; inside the
 * window it latches as above) it makes no read, sets and posts nothing, logs
 * the one line with `notConfiguredLatchOutcome`'s outcome and writes no
 * startup-errors entry, and still answers `latched`.
 * `site` is the line's prefix (default `spawnForPersona`). Never throws.
 */
async function conflictAt(
  key: string,
  err: unknown,
  operation: RefusedOperation,
  lastRead: LastRowRead,
  what: string,
  ref: string,
  site = 'spawnForPersona',
): Promise<SpawnPersonaResult | undefined> {
  if (classifyAdError(err).errorClass !== AD_ERROR_CLASS_CONFLICT) return undefined
  const latch = conflictLatch
  if (latch === undefined) {
    logConflict(site, what, ref, err, LATCH_OUTCOME_NO_LATCH)
    return { key, action: 'latched' }
  }
  if (!latchEntryConfigured(key)) {
    logConflict(site, what, ref, err, notConfiguredConflictOutcome(err, operation))
    return { key, action: 'latched' }
  }
  const recorded = await recordedRowState(key, lastRead, site)
  if ('skipped' in recorded || !personaEligibleNow(key)) return { key, action: 'deferred' }
  if ('latched' in recorded) {
    logConflict(site, what, ref, err, recorded.outcome)
    return { key, action: 'latched' }
  }
  const { rowState } = recorded
  try {
    latch.setFromConflict(key, err, { refusedOperation: operation, rowState })
  } catch (setErr) {
    logConflict(site, what, ref, err, `latching the persona failed: ${describeThrownValue(setErr)}`)
    return { key, action: 'latched' }
  }
  logConflict(site, what, ref, err, 'the persona latched')
  return { key, action: 'latched' }
}

/**
 * `conflictAt`'s one line for a CONFLICT at `what` for `ref`, with `outcome`
 * (what became of the latch), logged once the latch is set or has failed.
 */
function logConflict(site: string, what: string, ref: string, err: unknown, outcome: string): void {
  console.error(
    `[slack] ${site}: ${what} refused for ${ref}: ${describeAdFailureForLog(err)} — CONFLICT: ${outcome}; ` +
      `no spawn-failure notice; nothing more is called`,
  )
}

/** The latch line's outcome with no latch installed. */
const LATCH_OUTCOME_NO_LATCH = 'no latch is installed, so nothing is latched'

/**
 * Latch persona `key` on the thrown UNUSABLE NAME `err`: the installed latch's `set` with `unusableNameSetInput`'s input
 * (the case "unusable recorded name", the refused operation "none",
 * `rowState`, the classification's message as the description and the
 * session quoted in it). The latch's set observers then run, holds before
 * the notice (`main()`), and the notice reaction posts once per
 * episode. Answers the latch line's outcome text: the set's outcome
 * (`LATCH_SET_OUTCOME_TEXT`), `LATCH_OUTCOME_NO_LATCH` with no latch
 * installed, `notConfiguredLatchOutcome`'s with nothing set for a persona no
 * longer in the applied configuration and outside its open teardown window
 * (`latchEntryConfigured`), or that latching failed and what
 * it threw. Logs nothing; never throws.
 */
function latchOnUnusableName(key: string, err: unknown, rowState: LatchRowState): string {
  if (conflictLatch === undefined) return LATCH_OUTCOME_NO_LATCH
  if (!latchEntryConfigured(key)) return notConfiguredLatchOutcome(LATCH_CASE_UNUSABLE_RECORDED_NAME, REFUSED_OPERATION_NONE)
  return setUnusableNameLatch(key, err, rowState)
}

/**
 * `latchOnUnusableName`'s set, for a caller that has already asked
 * `latchEntryConfigured` (so the query is asked once per entry): the
 * installed latch's `set`, answering the latch line's outcome text. Logs
 * nothing; never throws.
 */
function setUnusableNameLatch(key: string, err: unknown, rowState: LatchRowState): string {
  const latch = conflictLatch
  if (latch === undefined) return LATCH_OUTCOME_NO_LATCH
  try {
    const input = unusableNameSetInput(key, err, rowState)
    // Not reached: every caller has checked `isUnusableNameError`.
    if (input === undefined) return 'nothing is latched (the answer is not UNUSABLE NAME)'
    return LATCH_SET_OUTCOME_TEXT[latch.set(key, input)] ?? 'the persona latched'
  } catch (setErr) {
    return `latching the persona failed: ${describeThrownValue(setErr)}`
  }
}

/**
 * The one line for an UNUSABLE NAME answer at `what` for `ref`, with `outcome` (what became of the latch). The answer
 * is rendered by the redacting describer, never raw.
 */
function logUnusableName(site: string, what: string, ref: string, err: unknown, outcome: string): void {
  console.error(
    `[slack] ${site}: ${what} refused for ${ref}: ${describeAdFailureForLog(err)} — UNUSABLE NAME: ${outcome}; ` +
      `no spawn-failure notice; nothing more is called`,
  )
}

/**
 * the UNUSABLE NAME row of the ladder's
 * refusal handling, at every spawn and `resume` the collision ladder makes
 * (its reuse spawns included) and at a kill of the restart path or the
 * live-row sequence (`latchOnKillOutcomeAt`). `err` was thrown
 * by that call for persona `key`. It is the row's only when
 * `isUnusableNameError` (the classifier) answers true; for any
 * other value it answers `undefined` and the site goes on as before (every
 * other `ErrInternal` is UNCLASSIFIED).
 *
 * For an UNUSABLE NAME it latches the persona (`setUnusableNameLatch`) with
 * the row state `lastRead`, the state the path last read before the call,
 * or, when it read nothing (`NOTHING_READ`), exactly one latch-time `status`
 * read (`latchTimeRowState`; when that read latched the persona itself, its
 * latch stands and nothing more is set). It logs one line (`site` and
 * `what` name the call) and answers `latched`: no spawn-failure notice, no
 * `spawn-failed` entry, nothing counted (the answer arms no retry timer), and
 * the caller kills, deletes, launches and reuses nothing more, so no
 * tmux-touching call follows. With no latch installed it makes no
 * read, sets nothing, logs the one line saying so, and still answers
 * `latched`; so it does, with `notConfiguredLatchOutcome`'s outcome, for a
 * persona no longer in the applied configuration and outside its open
 * teardown window (`latchEntryConfigured`, asked once).
 * Never throws.
 */
async function unusableNameAt(
  key: string,
  err: unknown,
  lastRead: LastRowRead,
  site: string,
  what: string,
  ref: string,
): Promise<LatchedSiteResult | undefined> {
  if (!isUnusableNameError(err)) return undefined
  if (conflictLatch === undefined) {
    logUnusableName(site, what, ref, err, LATCH_OUTCOME_NO_LATCH)
    return { key, action: 'latched' }
  }
  if (!latchEntryConfigured(key)) {
    logUnusableName(site, what, ref, err, notConfiguredLatchOutcome(LATCH_CASE_UNUSABLE_RECORDED_NAME, REFUSED_OPERATION_NONE))
    return { key, action: 'latched' }
  }
  const recorded = await recordedRowState(key, lastRead, site)
  if ('skipped' in recorded || !personaEligibleNow(key)) return { key, action: 'deferred' }
  logUnusableName(
    site,
    what,
    ref,
    err,
    'latched' in recorded ? recorded.outcome : setUnusableNameLatch(key, err, recorded.rowState),
  )
  return { key, action: 'latched' }
}

/**
 * The refusal handling of a spawn or `resume` the collision ladder makes
 * First, for a CONFLICT or an UNUSABLE NAME, the latch
 * check after the awaited call (`latchedElsewhereDuringCall`
 *): a persona latched elsewhere during the call answers `latched`
 * with nothing set. Then the CONFLICT row (`conflictAt`, which latches the
 * persona and answers `latched`, with the refused operation "plain spawn"
 * for a spawn and "resume" for a resume, and `lastRead` as its row state),
 * then the UNUSABLE NAME row (`unusableNameAt`, which latches it with the
 * refused operation "none" and answers `latched`), then the refusal rows
 * (`refusalAt`, which answers `failed`). `undefined` for any other value,
 * which the site handles as before. Never throws.
 */
async function launchRefusalAt(
  key: string,
  err: unknown,
  verb: 'spawn' | 'resume',
  what: string,
  ref: string,
  lastRead: LastRowRead,
): Promise<SpawnPersonaResult | undefined> {
  const operation = verb === 'resume' ? REFUSED_OPERATION_RESUME : REFUSED_OPERATION_PLAIN_SPAWN
  if (latchedElsewhereDuringCall(key, err, 'spawnForPersona', what, ref)) return { key, action: 'latched' }
  return (
    (await conflictAt(key, err, operation, lastRead, what, ref)) ??
    (await unusableNameAt(key, err, lastRead, 'spawnForPersona', what, ref)) ??
    refusalAt(key, err, verb, 'spawnForPersona', what, ref)
  )
}

// ---------------------------------------------------------------------------
// Reads of a persona's own row
// ---------------------------------------------------------------------------

/** Whether a key is a persona of the applied configuration now. */
export type ConfiguredPersonaQuery = (key: string) => boolean

/**
 * The installed configured-persona query. Production installs one in
 * `main()` that reads the applied configuration at each call, so a persona an
 * apply adds or removes counts, or stops counting, at once. Its two readers
 * take opposite defaults when none is installed (unit tests, the integration
 * driver) or when it throws:
 *   - the row-read rule (`configuredReadingOf`: `readPersonaOwnRow`,
 *     `applyOwnRowStatusStep`) counts no key as configured, so no row read
 *     latches anyone by the note or launch-start rule;
 *   - the CONFLICT and UNUSABLE NAME latch entries (`latchEntryConfigured`)
 *     latch as for a configured persona, so the latch's own behaviour is
 *     unchanged where no configuration is applied.
 */
let configuredPersonaQuery: ConfiguredPersonaQuery | undefined
let personaEligibilityQuery: ((key: string) => boolean) | undefined

/** Current applied eligibility; distinct from configured identity and AD state. */
export function setPersonaEligibilityQuery(query: ((key: string) => boolean) | undefined): void {
  personaEligibilityQuery = query
  setOutageEligibilityQuery(query, key => !deliveryLifecycle || deliveryLifecycle.active(key))
}
function personaEligibleNow(key: string): boolean {
  try { return personaEligibilityQuery?.(key) ?? true } catch { return false }
}


/** Install the configured-persona query (production: `main()`), or remove it with undefined. */
export function setConfiguredPersonaQuery(query: ConfiguredPersonaQuery | undefined): void {
  configuredPersonaQuery = query
}

/** Test-only seam: remove any installed configured-persona query. */
export function _resetConfiguredPersonaQuery(): void {
  configuredPersonaQuery = undefined
}

/**
 * Whether a CONFLICT or UNUSABLE NAME latch entry (`conflictAt`,
 * `latchOnConflict`, `unusableNameAt`, `latchOnUnusableName`) latches persona
 * `key`: false only when the installed
 * configured-persona query answers that `key` is not a persona of the
 * applied configuration (a launch or recovery that began before an apply
 * removed it) and the key's persona teardown window is not open
 * (`teardownWindowOpen`). Inside an open window the entry latches as for a
 * configured persona: an apply removes the persona
 * from the configuration before its teardown runs, the latch's notice goes
 * through the notice episodes to the persona notifier, whose open window
 * writes it as one `persona-teardown-notice` entry and posts nothing, and the
 * teardown forgets the latch silently once the launch in flight has settled.
 * With no query installed the entry latches as for a configured persona; a
 * query that throws does too, with one line:
 *
 * [slack] configured-persona query for <ref> failed: <thrown value> — the latch entry latches as for a configured persona
 *
 * The note, launch-start, CONFLICT and UNUSABLE NAME latches all ask the one
 * installed query. Never throws.
 */
function latchEntryConfigured(key: string): boolean {
  const query = configuredPersonaQuery
  if (query === undefined) return true
  let configured: boolean
  try {
    configured = query(key) === true
  } catch (err) {
    console.error(latchEntryQueryFailedLine(key, describeThrownValue(err)))
    return true
  }
  return configured || teardownWindowOpen(key)
}

/** `latchEntryConfigured`'s one line when the configured-persona query throws for persona `key`; `failure` is the thrown value as `describeThrownValue` renders it (redacted). Pure. */
export function latchEntryQueryFailedLine(key: string, failure: string): string {
  return (
    `[slack] configured-persona query for ${keyRef(key)} failed: ${failure} — ` +
    `the latch entry latches as for a configured persona`
  )
}

/**
 * Whether persona `key`'s teardown window is open, read
 * through the installed notice episodes (`setStuckLaunchEpisodes`; production:
 * `main()`'s, whose teardown query is the persona notifier's
 * `teardownWindowState`), the episodes the latch's notice goes through. With
 * none installed it is not open. Never throws.
 */
function teardownWindowOpen(key: string): boolean {
  try {
    return stuckLaunchEpisodes?.teardownWindowState(key) === 'open'
  } catch {
    return false
  }
}

/** The not-configured outcome (`notConfiguredLatchOutcome`) of a thrown CONFLICT `err`: its case and `operation`. Never throws. */
function notConfiguredConflictOutcome(err: unknown, operation: RefusedOperation): string {
  return notConfiguredLatchOutcome(recogniseConflictCase(conflictDescriptionOf(err)), operation)
}

/**
 * What the session manager uses of the server's one retired-key store
 * (`src/retired-keys.ts`): `isMarked`, asked at every own-row read, and
 * `clear`, on the row-read rule's clear decision;
 * `isRecorded` and `isMarked`, asked at each launch decision and by the
 * restart path's reconnect adapter (`retiredKeyReadingOf`); and
 * `mark`, the "new life has begun" mark's one writer, called when a reuse
 * spawn for a recorded key succeeds and, to write again a mark whose write
 * failed, at the key's next launch decision; and
 * `recordGeneration`, read when a launch attempt starts and at a reuse
 * spawn's success, so that a key recorded during the attempt, a re-record
 * that wrote nothing included, gets no mark (`reuseSuccessAction`);
 * and `record`, the start sweep's one batch record of absent personas' keys
 * (`recordAbsentPersonaKeys`).
 */
export type SessionRetiredKeys = Pick<RetiredKeyStore, 'isRecorded' | 'isMarked' | 'mark' | 'clear' | 'recordGeneration' | 'record'>

/**
 * The installed retired-key store. Production installs the one store
 * `main()` loads, before the start sweep, so the clear is active at the first
 * row the server reads. With none installed (unit tests, the integration
 * driver, the CLI, which never writes the record) no key
 * counts as recorded or marked, so no own-row read clears an entry, every
 * read behaves as it does with no store (`readPersonaOwnRow`,
 * `applyOwnRowStatusStep`), and every launch path launches as for a key that
 * is not retired.
 */
let retiredKeyStore: SessionRetiredKeys | undefined

/** Install the server's retired-key store (production: `main()`), or remove it with undefined. */
export function setRetiredKeyStore(store: SessionRetiredKeys | undefined): void {
  retiredKeyStore = store
}

/** Test-only seam: remove any installed retired-key store. */
export function _resetRetiredKeyStore(): void {
  retiredKeyStore = undefined
}

/**
 * The installed old-life hold set (`createOldLifeHoldSet`,
 * `src/retired-keys.ts`). Production installs the one set `main()` builds,
 * before the start sweep, the set the reload controller's apply step 1
 * begins holds in. The session manager ends or re-points a hold at every
 * read it makes of a held row (`noteOldLifeRowRead`), ends a key's hold when
 * its reuse begins its new life (`endOldLifeHoldForNewLife`), begins the
 * start sweep's holds (`reconcileOrphans`) and marks a hold kill-failed when
 * the persona teardown's kill decided the ordinary kill-failure alert
 * (`killPersonaInstanceForTeardown`). With none installed (unit
 * tests, the integration driver, the CLI) no row is held: every hold query
 * answers not held, no hold begins, and every hook does nothing.
 */
let oldLifeHolds: OldLifeHoldSet | undefined

/**
 * The state of each held row last read, by instance id (`noteOldLifeRowRead`):
 * the seed of the next wait's request on it. Dropped when its hold ends.
 */
const oldLifeLastReadState = new Map<string, string>()

/**
 * The tmux session of each held row, by instance id, as the start sweep's
 * listing named it when it began or kept the row's hold
 * (`noteOldLifeHoldSession`): the session a wait's kill-failure alert names
 * before a `get` of the row has read one. Dropped when its hold ends.
 */
const oldLifeSessionNames = new Map<string, string>()

/**
 * The stop of each old-life wait a hold's end stopped while it ran
 * (`onOldLifeHoldEnd`), by the held instance id: the registry's
 * `stopNoLaunch` promise, which resolves once the stopped wait has settled.
 * The end-retry observer (`createOldLifeHoldEndRetry`) retries a persona
 * whose own `cscb_<key>` that wait was on only once it has settled. Each
 * entry is dropped when its stop resolves.
 */
const oldLifeHoldEndStops = new Map<string, Promise<boolean>>()

/** Removes the hold-end observer from the installed hold set; undefined while none is registered. */
let removeOldLifeHoldEndObserver: (() => void) | undefined

/**
 * Install the server's old-life hold set (production: `main()`), or remove it
 * with undefined. One end observer is registered on it
 * (`onOldLifeHoldEnd`): a hold's end ends its old-life wait.
 */
export function setOldLifeHolds(holds: OldLifeHoldSet | undefined): void {
  removeOldLifeHoldEndObserver?.()
  removeOldLifeHoldEndObserver = undefined
  oldLifeHolds = holds
  oldLifeLastReadState.clear()
  oldLifeSessionNames.clear()
  oldLifeHoldEndStops.clear()
  if (holds !== undefined) removeOldLifeHoldEndObserver = holds.onEnd(onOldLifeHoldEnd)
}

/** Test-only seam: remove any installed old-life hold set and its end observer. */
export function _resetOldLifeHolds(): void {
  setOldLifeHolds(undefined)
}

/**
 * The hold set's end observer: a hold that ends
 * ends its old-life wait through the registry's no-launch stop (reason
 * `hold-ended`), which never stops a live-row sequence that ends in a launch
 * on the same id. A wait whose kill is between tries, or in a try whose
 * UNAVAILABLE outcome would stand, ends those tries as a success (the kill's
 * hold-end query, option A), never as a stopped retry. The hold's
 * end also ends the wait's unclassified-error episode on the id, which
 * nothing else ends (`OldLifeWaitBindings.unclassifiedErrorEpisodes`).
 * The stop of a wait that ran is kept until it resolves
 * (`oldLifeHoldEndStops`), so the end-retry observer can retry a persona
 * waiting on its own row once the stopped wait has settled. Called
 * synchronously inside the hold's end; returns nothing to await. Never
 * throws.
 */
function onOldLifeHoldEnd(hold: OldLifeHold): void {
  oldLifeLastReadState.delete(hold.instanceId)
  oldLifeSessionNames.delete(hold.instanceId)
  try {
    oldLifeWaitBindings?.unclassifiedErrorEpisodes?.end(hold.instanceId, UNCLASSIFIED_ERROR_END_HOLD_ENDED)
  } catch (err) {
    console.error(`[slack] old-life hold: ending the unclassified-error episode of instanceId=${hold.instanceId} failed: ${describeThrownValue(err)}`)
  }
  try {
    const registry = liveRowSequenceRegistry
    const ran = registry?.isNoLaunchRunning(hold.instanceId) === true
    const stopped = registry?.stopNoLaunch(hold.instanceId, LIVE_ROW_STOP_HOLD_ENDED)
    if (ran && stopped !== undefined) keepOldLifeHoldEndStop(hold.instanceId, stopped)
  } catch (err) {
    console.error(`[slack] old-life hold: stopping the wait on instanceId=${hold.instanceId} failed: ${describeThrownValue(err)}`)
  }
}

/**
 * Keep the stop of the wait a hold's end stopped on `instanceId` until it
 * resolves (`oldLifeHoldEndStops`). Never throws.
 */
function keepOldLifeHoldEndStop(instanceId: string, stopped: Promise<boolean>): void {
  oldLifeHoldEndStops.set(instanceId, stopped)
  const drop = (): void => {
    if (oldLifeHoldEndStops.get(instanceId) === stopped) oldLifeHoldEndStops.delete(instanceId)
  }
  void stopped.then(drop, drop)
}

/**
 * The stop a hold's end made of the wait on `instanceId` while it ran
 * (`onOldLifeHoldEnd`), until that stopped wait has settled; undefined when
 * none is pending. Never throws.
 */
function pendingOldLifeHoldEndStop(instanceId: string): Promise<boolean> | undefined {
  return oldLifeHoldEndStops.get(instanceId)
}

/** A read of a row gave its state (and, from a `get` or a `list` row, its `cwd`). */
export const OLD_LIFE_ROW_READ_STATE = 'state'
/** A read of a row found no row (`ErrSpawnNotFound`, by class). */
export const OLD_LIFE_ROW_READ_NO_ROW = 'no-row'
/** A completed `find-missing` run listed the row in its `ids`. */
export const OLD_LIFE_ROW_READ_FIND_MISSING_IDS = 'find-missing-ids'

/** What one read of a row answered, as `noteOldLifeRowRead` takes it. */
export type OldLifeRowRead =
  | { readonly kind: typeof OLD_LIFE_ROW_READ_STATE; readonly state: unknown; readonly cwd?: unknown }
  | { readonly kind: typeof OLD_LIFE_ROW_READ_NO_ROW }
  | { readonly kind: typeof OLD_LIFE_ROW_READ_FIND_MISSING_IDS }

/**
 * The one entry for a read of row `instanceId`: what ends or
 * re-points an old-life hold on it, whoever made the read. `by` names the
 * read in the end line (`<site>: <what>`).
 *   - a state `ended` ends the hold (`OLD_LIFE_HOLD_END_READ_ENDED`); a state
 *     `missing`, or no row, ends it (`OLD_LIFE_HOLD_END_READ_MISSING`); a
 *     listing in a completed `find-missing` run's `ids` ends it
 *     (`OLD_LIFE_HOLD_END_FIND_MISSING_IDS`);
 *   - any other state (`pending` included, and a state CSCB does not know)
 *     keeps it, and a `cwd` the read carries that differs from the held
 *     directory replaces it (no line).
 * No kill outcome reaches this entry: a kill's success (`kill_sent` true,
 * false or absent, `ErrSpawnNotFound` at the kill), a CONFLICT and every
 * other answer to a kill end nothing; a kill retry's
 * between-try `status` read that finds the row finished is a read, and ends
 * the hold through its own call here. With no hold set installed, or no hold
 * on the id, nothing happens. Makes no agent-director call. Never throws.
 */
export function noteOldLifeRowRead(instanceId: string, read: OldLifeRowRead, by: string): void {
  const holds = oldLifeHolds
  if (holds === undefined || typeof instanceId !== 'string') return
  try {
    if (holds.holdOf(instanceId) === undefined) return
    if (read.kind === OLD_LIFE_ROW_READ_NO_ROW) {
      holds.end(instanceId, OLD_LIFE_HOLD_END_READ_MISSING, `${by}: no row`)
      return
    }
    if (read.kind === OLD_LIFE_ROW_READ_FIND_MISSING_IDS) {
      holds.end(instanceId, OLD_LIFE_HOLD_END_FIND_MISSING_IDS, by)
      return
    }
    if (read.state === 'ended' || read.state === 'missing') {
      const reason: OldLifeHoldEndReason = read.state === 'ended' ? OLD_LIFE_HOLD_END_READ_ENDED : OLD_LIFE_HOLD_END_READ_MISSING
      holds.end(instanceId, reason, by)
      return
    }
    // the state a live read gave seeds the hold's next wait.
    if (isSafeIdentifier(read.state)) oldLifeLastReadState.set(instanceId, read.state)
    if (typeof read.cwd === 'string' && read.cwd !== '') holds.replaceDirectory(instanceId, read.cwd)
  } catch (err) {
    // Not reached (the hold set never throws); the hold stays as it was.
    console.error(`[slack] old-life hold: noting the read of instanceId=${instanceId} failed: ${describeThrownValue(err)}`)
  }
}

/** `<site>: <what>`, the read an own-row read site names in a hold's end line. */
function oldLifeReadName(at: OwnRowReadSite): string {
  return `${at.site}: ${at.what}`
}

/**
 * One `status` answer from persona `key`'s own row, given to the old-life
 * read entry (`noteOldLifeRowRead`): a returned result's
 * state, or no row for a thrown `ErrSpawnNotFound` (by class); any other
 * thrown value read nothing and is not given. A `status` result carries no
 * `cwd`. Never throws.
 */
function noteOldLifeStatusAnswer(key: string, answer: OwnRowStatusAnswer, at: OwnRowReadSite): void {
  if ('thrown' in answer) {
    if (isAdErrorInstance(answer.thrown, ErrSpawnNotFound)) {
      noteOldLifeRowRead(personaInstanceId(key), { kind: OLD_LIFE_ROW_READ_NO_ROW }, oldLifeReadName(at))
    }
    return
  }
  noteOldLifeRowRead(personaInstanceId(key), { kind: OLD_LIFE_ROW_READ_STATE, state: answer.result.state }, oldLifeReadName(at))
}

/**
 * End the old-life hold on persona key `key`'s own row (`cscb_<key>`)
 * because a reuse spawn for the key began its new life: a reuse that succeeded reset a finished row, so the old life is
 * over. Called at a recorded key's reuse success (`reuseSuccessAction`), and
 * at a reuse that timed out but launched, whose `get` read this launch's row
 * (`markNewLifeAfterTimedOutReuse`), whatever the mark's write
 * did; `readName` names that read in the hold's end line. With no hold set
 * installed, or no hold on the id, nothing happens. Never throws.
 */
function endOldLifeHoldForNewLife(key: string, readName: string = OLD_LIFE_NEW_LIFE_READ): void {
  const holds = oldLifeHolds
  if (holds === undefined) return
  try {
    holds.end(personaInstanceId(key), OLD_LIFE_HOLD_END_NEW_LIFE, readName)
  } catch (err) {
    // Not reached (the hold set never throws).
    console.error(`[slack] old-life hold: ending the hold of ${keyRef(key)} for its new life failed: ${describeThrownValue(err)}`)
  }
}

/**
 * Whether key `key` is recorded as retired with its "new life has begun" mark
 * set, by the installed store, for the row-read rule. No store
 * installed, or an `isMarked` that throws, counts as not marked, so nothing
 * is cleared. Never throws.
 */
function retiredMarkOf(key: string): boolean {
  const store = retiredKeyStore
  if (store === undefined) return false
  try {
    return store.isMarked(key) === true
  } catch (err) {
    console.error(`[slack] retired-keys: the mark query for ${keyRef(key)} failed: ${describeThrownValue(err)}; nothing is cleared`)
    return false
  }
}

/** What the installed retired-key store says of a key (`retiredKeyReadingOf`). */
export interface RetiredKeyReading {
  /** The key is recorded as retired (a key held only in memory included). */
  readonly recorded: boolean
  /**
   * The key is recorded with its "new life has begun" mark set, a mark whose
   * write failed, held in memory for this server's life, included. Always
   * false when the key is not recorded.
   */
  readonly marked: boolean
}

/** The reading of a key that is not recorded. */
const RETIRED_KEY_NOT_RECORDED: RetiredKeyReading = Object.freeze({ recorded: false, marked: false })

/**
 * Whether persona key `key` is recorded as retired, and whether its "new
 * life has begun" mark is set, by the installed store: read at each launch decision for the key, at the live-row
 * sequence's start entry and by the restart path's reconnect adapter, so
 * every reader reads the one store `main()` installed. With no store
 * installed the key is not recorded. A query that throws gives one line: a
 * recorded query that throws reads not recorded, as with no store; a mark
 * query that throws reads not marked, so the row is the old life, erring
 * toward a fresh start. Never throws.
 */
export function retiredKeyReadingOf(key: string): RetiredKeyReading {
  const store = retiredKeyStore
  if (store === undefined) return RETIRED_KEY_NOT_RECORDED
  try {
    if (store.isRecorded(key) !== true) return RETIRED_KEY_NOT_RECORDED
  } catch (err) {
    console.error(
      `[slack] retired-keys: the recorded query for ${keyRef(key)} failed: ${describeThrownValue(err)}; taken as not recorded`,
    )
    return RETIRED_KEY_NOT_RECORDED
  }
  try {
    return { recorded: true, marked: store.isMarked(key) === true }
  } catch (err) {
    console.error(
      `[slack] retired-keys: the mark query for ${keyRef(key)} failed: ${describeThrownValue(err)}; taken as not marked, so its row is the old life`,
    )
    return { recorded: true, marked: false }
  }
}

/**
 * Persona key `key`'s record generation in the installed store: how many recordings named it in this server's life
 * (`RetiredKeyStore.recordGeneration`), read when a launch attempt starts
 * (`retiredKeyAttemptStartOf`) and at a reuse spawn's success. Undefined
 * with no store installed, or when the query throws, which gives one line;
 * `reuseSuccessAction` takes an
 * undefined generation as a recording it cannot rule out, so no mark is set,
 * erring toward a fresh start. Never throws.
 */
function retiredRecordGenerationOf(key: string): number | undefined {
  const store = retiredKeyStore
  if (store === undefined) return undefined
  try {
    return store.recordGeneration(key)
  } catch (err) {
    console.error(
      `[slack] retired-keys: the record-generation query for ${keyRef(key)} failed: ${describeThrownValue(err)}; a recording during the launch attempt cannot be ruled out, so no mark is set`,
    )
    return undefined
  }
}

/**
 * Persona key `key`'s reading at one of its launch decisions: `retiredKeyReadingOf`, and, for a recorded key whose mark is
 * set, one call of the store's `mark`, which writes again a mark whose
 * earlier write failed and is held only in memory, and writes nothing for a
 * mark already in the file. The store logs its write and its failure; a
 * `mark` that throws gives one line. The reading is answered whatever the
 * write did. Never throws.
 */
function retiredLaunchReadingOf(key: string): RetiredKeyReading {
  const reading = retiredKeyReadingOf(key)
  const store = retiredKeyStore
  if (!reading.marked || store === undefined) return reading
  try {
    store.mark(key)
  } catch (err) {
    console.error(
      `[slack] retired-keys: writing the held mark of ${keyRef(key)} again failed: ${describeThrownValue(err)}; this server still reads it as marked`,
    )
  }
  return reading
}

/**
 * The installed store's reading of persona key `key` and its record
 * generation when a launch attempt starts (
 * `RetiredKeyAttemptStart`): `reading` when the attempt has already read the
 * key (the collision ladder's launch decision), else `retiredKeyReadingOf`;
 * the generation is read only for a recorded key
 * (`retiredRecordGenerationOf`). Taken by the collision ladder at its start
 * (`runPersonaLadder`), by the live-row sequence's start entry
 * (`startLiveRowSequence`), and by a reuse spawn with no attempt context just
 * before its call. Never throws.
 */
function retiredKeyAttemptStartOf(key: string, reading: RetiredKeyReading = retiredKeyReadingOf(key)): RetiredKeyAttemptStart {
  return { recorded: reading.recorded, marked: reading.marked, generation: reading.recorded ? retiredRecordGenerationOf(key) : undefined }
}

/** `<how>` of the in-flight reuse line: the key was not recorded when the launch attempt started. */
export const REUSE_RECORDED_SINCE_NOT_RECORDED_AT_START = 'it was not recorded when the launch attempt started'

/** `<how>` of the in-flight reuse line: a recording named the key again since the launch attempt started. */
export const REUSE_RECORDED_SINCE_RECORDED_AGAIN = 'recorded again while the launch attempt was in flight'

/** `<how>` of the in-flight reuse line: a record generation could not be read. */
export const REUSE_RECORDED_SINCE_GENERATION_UNREADABLE =
  'its record generation could not be read, so a recording during the launch attempt cannot be ruled out'

/** How a key came to be recorded during a reuse spawn's launch attempt: one of the three `<how>` texts. */
export type ReuseRecordedSince =
  | typeof REUSE_RECORDED_SINCE_NOT_RECORDED_AT_START
  | typeof REUSE_RECORDED_SINCE_RECORDED_AGAIN
  | typeof REUSE_RECORDED_SINCE_GENERATION_UNREADABLE

/**
 * The in-flight reuse line: a reuse spawn of `ref`
 * succeeded for a key recorded during its launch attempt (`how`), so no mark
 * is set:
 *
 * [slack] reuseSpawnForPersona: <ref>'s key was recorded as retired while this reuse spawn's launch attempt was in flight (<how>) — the launch was decided before that recording, so its life is the old life: no mark is set; answering spawned
 */
export function reuseRecordedInFlightLine(ref: string, how: ReuseRecordedSince): string {
  return `[slack] ${REUSE_SPAWN_SITE}: ${ref}'s key was recorded as retired while this reuse spawn's launch attempt was in flight (${how}) — the launch was decided before that recording, so its life is the old life: no mark is set; answering spawned`
}

/**
 * The action a reuse spawn of persona `key` that succeeded answers (
 * success row), given `start`, the installed store's
 * reading of the key and its record generation when the launch attempt the
 * reuse runs in started (`retiredKeyAttemptStartOf`; just before the call
 * for a reuse with no attempt context):
 *   - `fresh-retired` when the key was recorded both at the attempt's start
 *     and now, and its record generation now equals the start's, so no
 *     recording named it since: its "new life has begun" mark is set through
 *     the store's `mark`, the mark's one writer, unless it is already set;
 *   - `spawned` for a key not recorded now, with nothing written;
 *   - `spawned` for a key recorded since the attempt started (not recorded
 *     then, or recorded again since, whether that cleared a mark or, for a
 *     key with no mark, wrote nothing; a generation that could not be read
 *     counts as such a recording): the launch was decided before that
 *     recording, under the declaration the attempt carries, so its life is
 *     the life being retired, and no mark is set. One line
 *     (`reuseRecordedInFlightLine`, `<how>` one of the
 *     `REUSE_RECORDED_SINCE_*` texts):
 *
 * [slack] reuseSpawnForPersona: <ref>'s key was recorded as retired while this reuse spawn's launch attempt was in flight (<how>) — the launch was decided before that recording, so its life is the old life: no mark is set; answering spawned
 *
 * For `fresh-retired`, one line names `ref`, that its new life has begun and
 * what the mark's write did, and then the old-life hold on `cscb_<key>`, if
 * any, ends with the new-life reason, whatever the mark's write did
 * (`endOldLifeHoldForNewLife`):
 *
 * [slack] reuseSpawnForPersona: <ref>'s key is retired and its new life has begun — answering fresh-retired; <mark>
 *
 * A write that fails is held in memory by the store (its own one line), so
 * this server reads the key as marked and writes the mark again at the key's
 * next launch decision (`retiredLaunchReadingOf`); a restart loses it.
 * Never throws.
 */
function reuseSuccessAction(key: string, ref: string, start: RetiredKeyAttemptStart): 'spawned' | typeof SPAWN_ACTION_FRESH_RETIRED {
  const decided = setNewLifeMarkForReuse(key, start)
  switch (decided.kind) {
    case NEW_LIFE_MARK_NOT_RECORDED:
      return 'spawned'
    case NEW_LIFE_MARK_RECORDED_SINCE:
      console.error(reuseRecordedInFlightLine(ref, decided.how))
      return 'spawned'
    case NEW_LIFE_MARK_SET:
      console.error(
        `[slack] ${REUSE_SPAWN_SITE}: ${ref}'s key is retired and its new life has begun — answering ${SPAWN_ACTION_FRESH_RETIRED}; ${decided.mark}`,
      )
      // the new life implies the old row was finished, so the
      // key's old-life hold ends, whatever the mark's write did.
      endOldLifeHoldForNewLife(key)
      return SPAWN_ACTION_FRESH_RETIRED
  }
}

/** `setNewLifeMarkForReuse`: the key is not recorded now; nothing is written. */
const NEW_LIFE_MARK_NOT_RECORDED = 'not-recorded'
/** `setNewLifeMarkForReuse`: the key was recorded since the launch attempt started; no mark is set. */
const NEW_LIFE_MARK_RECORDED_SINCE = 'recorded-since'
/** `setNewLifeMarkForReuse`: the key's "new life has begun" mark is set (`mark` says what the write did). */
const NEW_LIFE_MARK_SET = 'set'

/** What `setNewLifeMarkForReuse` did. */
type NewLifeMarkDecision =
  | { readonly kind: typeof NEW_LIFE_MARK_NOT_RECORDED }
  | { readonly kind: typeof NEW_LIFE_MARK_RECORDED_SINCE; readonly how: ReuseRecordedSince }
  | { readonly kind: typeof NEW_LIFE_MARK_SET; readonly mark: string }

/**
 * The mark step of a reuse spawn of persona `key` that began a new life
 * shared by a reuse that succeeded (`reuseSuccessAction`)
 * and one that timed out but launched (`markNewLifeAfterTimedOutReuse`,
 *), given `start`, the store's reading of the key and its
 * record generation when the launch attempt started:
 *   - not recorded now (or no store installed): nothing written;
 *   - recorded since the attempt started (not recorded then, recorded again
 *     since, or a generation that could not be read): no mark, with `how`;
 *   - otherwise the "new life has begun" mark is set through the store's
 *     `mark`, the mark's one writer, unless it is already set; `mark` says
 *     what the write did (a failed write is held in memory by the store).
 * Logs nothing and ends no hold: each caller writes its own line and then
 * ends the key's old-life hold (`endOldLifeHoldForNewLife`) for a set mark.
 * Never throws.
 */
function setNewLifeMarkForReuse(key: string, start: RetiredKeyAttemptStart): NewLifeMarkDecision {
  const reading = retiredKeyReadingOf(key)
  const store = retiredKeyStore
  if (!reading.recorded || store === undefined) return { kind: NEW_LIFE_MARK_NOT_RECORDED }
  // a recording made since the launch attempt started retires
  // the life this launch began, so that life is never marked as the new one.
  // The record generation shows a re-record of an unmarked key, which writes nothing.
  const generationNow = start.recorded && start.generation !== undefined ? retiredRecordGenerationOf(key) : undefined
  const recordedSince: ReuseRecordedSince | undefined = !start.recorded
    ? REUSE_RECORDED_SINCE_NOT_RECORDED_AT_START
    : start.generation === undefined || generationNow === undefined
      ? REUSE_RECORDED_SINCE_GENERATION_UNREADABLE
      : generationNow !== start.generation
        ? REUSE_RECORDED_SINCE_RECORDED_AGAIN
        : undefined
  if (recordedSince !== undefined) return { kind: NEW_LIFE_MARK_RECORDED_SINCE, how: recordedSince }
  let mark: string
  if (reading.marked) {
    mark = 'its mark was already set, so nothing is written'
  } else {
    let outcome: string
    try {
      outcome = store.mark(key)
    } catch (err) {
      outcome = `threw: ${describeThrownValue(err)}`
    }
    switch (outcome) {
      case RETIRED_KEYS_WRITTEN:
        mark = 'its mark is set in the retired-key record'
        break
      case RETIRED_KEYS_UNCHANGED:
        mark = 'its mark was already set, so nothing is written'
        break
      case RETIRED_KEYS_NOT_RECORDED:
        // Not reached: the key was read recorded just above, and nothing runs in between.
        return { kind: NEW_LIFE_MARK_NOT_RECORDED }
      case RETIRED_KEYS_WRITE_FAILED:
        mark =
          "writing its mark failed, so this server holds the mark in memory and writes it again at the key's next launch decision"
        break
      default:
        mark = `setting its mark ${outcome}; this server reads the key as it did before`
    }
  }
  return { kind: NEW_LIFE_MARK_SET, mark }
}

/**
 * The read name the old-life hold's end line gives a reuse that timed out
 * but launched, whose `get` read this launch's row.
 */
export const OLD_LIFE_NEW_LIFE_AFTER_TIMEOUT_READ = "spawnForPersona: get after the reuse spawn's launch timeout read this launch's row"

/**
 * The line of a reuse of a retired key that timed out but launched: its `get` read this launch's row, so the key's new life
 * has begun; `mark` says what the mark's write did. The launch still answers
 * `retrying`:
 *
 * [slack] spawnForPersona: <ref>'s key is retired and its reuse spawn timed out but launched (its row is this launch's) — its new life has begun; <mark>; the launch answers retrying
 */
export function timedOutReuseNewLifeLine(ref: string, mark: string): string {
  return `[slack] spawnForPersona: ${ref}'s key is retired and its reuse spawn timed out but launched (its row is this launch's) — its new life has begun; ${mark}; the launch answers ${SPAWN_ACTION_RETRYING}`
}

/**
 * The line of a reuse of a key recorded as retired during its launch attempt
 * (`how`), which timed out but launched: no mark is
 * set, so its row is the old life:
 *
 * [slack] spawnForPersona: <ref>'s key was recorded as retired while its reuse spawn's launch attempt was in flight (<how>) — the reuse timed out but launched; its life is the old life: no mark is set
 */
export function timedOutReuseRecordedInFlightLine(ref: string, how: ReuseRecordedSince): string {
  return `[slack] spawnForPersona: ${ref}'s key was recorded as retired while its reuse spawn's launch attempt was in flight (${how}) — the reuse timed out but launched; its life is the old life: no mark is set`
}

/**
 * second trigger: a reuse spawn
 * of persona `key` that ended in a launch timeout, and whose one `get` read
 * this launch's row (its launch start inside the call's window), began the
 * key's new life. Through the same mark step as a reuse success
 * (`setNewLifeMarkForReuse`, with `start`, the attempt's start): for a key
 * recorded then and still, with no recording since, the mark is set (a
 * failed write held in memory) with one line (`timedOutReuseNewLifeLine`),
 * and the key's old-life hold ends with the new-life reason
 * (`endOldLifeHoldForNewLife`, read name
 * `OLD_LIFE_NEW_LIFE_AFTER_TIMEOUT_READ`), whose end observer retries a
 * persona waiting on it at once; a key recorded since gets one line
 * (`timedOutReuseRecordedInFlightLine`) and no mark; a key not recorded,
 * nothing. Answers whether the mark was set. The launch's result is not
 * changed by it. Never throws.
 */
function markNewLifeAfterTimedOutReuse(key: string, ref: string, start: RetiredKeyAttemptStart): boolean {
  const decided = setNewLifeMarkForReuse(key, start)
  switch (decided.kind) {
    case NEW_LIFE_MARK_NOT_RECORDED:
      return false
    case NEW_LIFE_MARK_RECORDED_SINCE:
      console.error(timedOutReuseRecordedInFlightLine(ref, decided.how))
      return false
    case NEW_LIFE_MARK_SET:
      console.error(timedOutReuseNewLifeLine(ref, decided.mark))
      endOldLifeHoldForNewLife(key, OLD_LIFE_NEW_LIFE_AFTER_TIMEOUT_READ)
      return true
  }
}

/**
 * Act on a clear decision of the row-read rule over one read of key `key`'s
 * own row: clear the key's entry through the installed store,
 * whose one line names the persona reference, the file and this read (the
 * state read, `at`'s site and what it read):
 *
 * [slack] retired-keys: persona=<key> entry cleared from "<path>" on its row read <state> with its mark set (<site>: <what>)
 * [slack] retired-keys: cannot clear persona=<key> from "<path>" on its row read <state> with its mark set (<site>: <what>)<failure>; the entry stays, and the next qualifying read clears it again
 *
 * A failed write leaves the entry, in memory and in the file, and the next
 * qualifying read tries again; the read's answer to its caller is the same
 * whatever the clear did. Applied beside any latch the same read decided.
 * Never throws.
 */
function clearRetiredEntryOnRead(key: string, decision: RowReadClearDecision, at: OwnRowReadSite): void {
  const store = retiredKeyStore
  if (store === undefined) return
  try {
    store.clear(key, `its row read ${decision.stateRead} with its mark set (${at.site}: ${at.what})`)
  } catch (err) {
    // Not reached (the store's clear never throws); the entry stays, and the read goes on.
    console.error(`[slack] retired-keys: clearing ${keyRef(key)}'s entry failed: ${describeThrownValue(err)}; the entry stays`)
  }
}

/** Who reads, in the own-row lines of the retry timer's row read (`readPersonaRowState`). */
export const RETRY_ROW_READ_SITE: OwnRowReadSite = Object.freeze({ site: 'unavailable-retry', what: 'retry row read' })

/** Who reads, in the own-row lines of the `working`-row wait's `status` reads (`waitForWaitingAndReconnect`; the persona's ref is added). */
export const WORKING_WAIT_STATUS_SITE: OwnRowReadSite = Object.freeze({ site: 'waitForWaitingAndReconnect', what: 'status read' })

/** Who reads, in the own-row lines of the collision ladder's collision `get` (`ladderGetThenAct`; the persona's ref is added). */
export const COLLISION_GET_SITE: OwnRowReadSite = Object.freeze({ site: 'spawnForPersona', what: 'collision get' })

/**
 * The installed kill-failure alerts (
 * `createKillFailureAlerts`, `src/persona-episodes.ts`). Production installs
 * `main()`'s, built over its notice episodes. The persona kills' alert
 * (`raisePersonaKillFailureAlert`) raises through it, and every own-row read
 * that reads the row `ended` or `missing`, or finds it gone, ends the
 * persona's kill-failure episode through it (`endKillFailureEpisodeOnRead`):
 * on the replacing path these are the collision ladder's `get` and the
 * live-row sequence's `get`s and between-try `status` reads, so a row seen
 * gone there ends the episode. With none installed (unit tests, the
 * integration driver) an alert is written as one log line only, and no
 * episode is ended.
 */
let killFailureAlerts: KillFailureAlerts | undefined

/** `failure` is already-redacted text (the caller's `describeThrownValue(err)`), never a raw caught error. */
export function buildReconnectKillFailureHoldQueryFailedLog(key: string, failure: string): string {
  return `[slack] reconnect persona=${key}: kill-failure hold query failed; held: ${failure}`
}

/** Match the engine's kill-failure hold at every reconnect mutation boundary. */
function hasOpenKillFailureAlert(key: string): boolean {
  try { return killFailureAlerts?.isOpen(key) === true }
  catch (error) {
    console.error(buildReconnectKillFailureHoldQueryFailedLog(key, describeThrownValue(error)))
    return true
  }
}

/** Install the kill-failure alerts (production: `main()`), or remove them with undefined. */
export function setKillFailureAlerts(alerts: KillFailureAlerts | undefined): void {
  killFailureAlerts = alerts
}

/** End persona `key`'s kill-failure episode for `reason` through the installed alerts. Never throws. */
function endKillFailureEpisode(key: string, reason: KillFailureEndReason): void {
  try {
    killFailureAlerts?.end(key, reason)
  } catch (err) {
    console.error(`[slack] kill-failure episode end for ${keyRef(key)} failed: ${describeThrownValue(err)}`)
  }
}

/**
 * The kill-failure episode's end at a read of persona `key`'s own row
 * a row read `ended` or `missing`
 * (`AGENT_DIRECTOR_DEAD_STATES`), or an answer of `ErrSpawnNotFound` (by
 * name: the row is gone), ends the persona's open episode silently. No other
 * answer ends it: not a live state, not `ErrSystemInstallDisappeared` (which
 * reads no row), and no kill's success. Never throws.
 */
function endKillFailureEpisodeOnRead(key: string, answer: { readonly state: unknown } | { readonly thrown: unknown }): void {
  if ('thrown' in answer) {
    if (isAdErrorInstance(answer.thrown, ErrSpawnNotFound)) endKillFailureEpisode(key, KILL_FAILURE_END_ROW_GONE)
    return
  }
  if (typeof answer.state === 'string' && AGENT_DIRECTOR_DEAD_STATES.has(answer.state)) {
    endKillFailureEpisode(key, KILL_FAILURE_END_ROW_FINISHED)
  }
}

/**
 * The server's one notice episodes instance, for the stuck-launch episode
 * (`createPersonaEpisodes`,
 * `src/persona-episodes.ts`). Production installs `main()`'s notice episodes
 * (`setStuckLaunchEpisodes`), before the start pass. Every own-row read that
 * reads the row live out of `pending` ends the persona's stuck-launch
 * episode through it (`endStuckLaunchEpisodeOnRead`), and the CONFLICT and
 * UNUSABLE NAME latch entries read a persona's teardown window through it
 * (`teardownWindowOpen`). With none installed (unit tests,
 * the integration driver) no episode is ended and no window is open.
 */
let stuckLaunchEpisodes: PersonaEpisodes | undefined

/** Install the notice episodes the stuck-launch episode lives in (production: `main()`), or remove them with undefined. */
export function setStuckLaunchEpisodes(episodes: PersonaEpisodes | undefined): void {
  stuckLaunchEpisodes = episodes
}

/**
 * The stuck-launch episode's end at a read of persona `key`'s own row
 * a row read `waiting`, `working`, `ask_user` or
 * `check_permission` (`isStuckLaunchEpisodeEndState`) ends the persona's open
 * episode silently, through the installed episodes, with one line when one
 * was open (`endStuckLaunchEpisode`). Nothing else ends it here: not
 * `pending`, `ended`, `missing`, no row (`ErrSpawnNotFound`), a failed read
 * or a kill. Never throws.
 */
function endStuckLaunchEpisodeOnRead(key: string, state: unknown): void {
  const episodes = stuckLaunchEpisodes
  if (episodes === undefined || !isStuckLaunchEpisodeEndState(state)) return
  endStuckLaunchEpisode(episodes, key, stuckLaunchEndRowLiveReason(state as string), (line) => console.error(line))
}

/** `readPersonaOwnRow` read the row: `latched` is true when this read latched the persona. */
export const OWN_ROW_READ_ROW = 'row'
/** `readPersonaOwnRow`'s `get` answered `ErrSpawnNotFound`: the row is absent. */
export const OWN_ROW_READ_ABSENT = 'absent'
/** `readPersonaOwnRow`'s `get` failed with any other error but UNUSABLE NAME, carried unchanged. */
export const OWN_ROW_READ_REFUSED = 'refused'
/** `readPersonaOwnRow`'s `get` answered UNUSABLE NAME: the persona latched, and there is no row to act on. */
export const OWN_ROW_READ_LATCHED = 'latched'
/** Local service eligibility ended; no row or AD failure is implied. */
export const OWN_ROW_READ_SKIPPED = 'skipped'

/** What one read of a persona's own row answers (`readPersonaOwnRow`). */
export type OwnRowRead =
  | { readonly kind: typeof OWN_ROW_READ_ROW; readonly row: GetResult; readonly latched: boolean }
  | { readonly kind: typeof OWN_ROW_READ_ABSENT }
  | { readonly kind: typeof OWN_ROW_READ_REFUSED; readonly error: unknown }
  | { readonly kind: typeof OWN_ROW_READ_LATCHED }
  | { readonly kind: typeof OWN_ROW_READ_SKIPPED }

/** Who reads, for `readPersonaOwnRow`'s log lines: `[slack] <site>: <what> for <ref>: …`. */
export interface OwnRowReadSite {
  /** Ordinary old-life retirement may read after service eligibility ends. */
  readonly oldLife?: true
  readonly site: string
  readonly what: string
  /** The persona's reference; `persona=<key>` when absent. */
  readonly ref?: string
  /**
   * Set for a `get` made in a context that routes an UNUSABLE NAME answer
   * instead of latching: the start sweep's
   * post-run `get`s. Names the context in the routed line
   * (`readPersonaOwnRow`). The row-read rule still applies to a row read.
   */
  readonly unusableNameRoutedIn?: string
  /**
   * Asked once the `get` settles, before anything is acted on: an answer
   * other than true (or a throw) means the read's caller has stopped, so
   * nothing is acted on (`ownRowActGoes`): the start sweep's
   * post-run `get`s once the server has begun shutting down. Absent: the
   * answer is acted on.
   */
  readonly actGoes?: () => boolean
}

/**
 * Whether `readPersonaOwnRow` acts on the answer of the `get` it made at
 * `at` (`OwnRowReadSite.actGoes`): true when `at` carries no check; when the
 * check answers other than true or throws, false, with one line:
 *
 * [slack] <site>: <what> for <ref>: the get settled after its caller stopped — not acted on: no latch, clear or episode end
 *
 * Never throws.
 */
function ownRowActGoes(key: string, at: OwnRowReadSite): boolean {
  if (!personaEligibleNow(key)) return false
  if (at.actGoes === undefined) return true
  let goes: boolean
  try {
    goes = at.actGoes() === true
  } catch {
    goes = false
  }
  if (!goes) {
    console.error(`${ownRowReadHead(key, at)}: the get settled after its caller stopped — not acted on: no latch, clear or episode end`)
  }
  return goes
}

/**
 * The one read of persona `key`'s own row (`cscb_<key>`) at the contract sites
 * one `get` through `withOutageDetection`, then the
 * row-read rule (`decideOwnRowRead`, `src/row-read-rules.ts`) through the
 * act step the start sweep's `list` rows share (`actOnOwnRowRead`). Answers:
 *
 *   - `row`, with `latched` true when this read latched the persona: the row
 *     is `key`'s own, `key` is configured (the installed
 *     `ConfiguredPersonaQuery`), and either
 * - the row reads `pending` with no launch start (
 *         absent, `null` or unparseable, `src/pending-row.ts`), whatever its
 *         `cwd`, `config_dir` or note: the persona latches with the case
 *         "launch start not recorded", the refused operation "none", the
 *         state `pending`, the session `slack_bot_<key>` and no description
 *         (`launchStartNotRecordedSetInput`), and the notice reaction posts
 * once per episode; or
 *       - the row's `liveness_note` is exactly `provenance_conflict`: the
 *         persona latches with the case "conflicting labels", the refused
 *         operation "P's bring-up", the row's state as this `get` read it,
 * the session `slack_bot_<key>` and no description,
 *         and the notice reaction posts the CONFLICT notice once per episode.
 *     The latch's set observers stop its timers and post, and nothing else
 *     is posted here. The caller then calls nothing more for the persona.
 * With no latch installed, or a `set` that throws,
 *     nothing is latched and `latched` is still true, as at the CONFLICT row
 *     (`conflictAt`). Every other note, an unknown note, no note, a `pending`
 *     row with a launch start, or either on a row that is not a configured
 * persona's own changes nothing (C14, C24);
 *   - `absent` for `ErrSpawnNotFound` (recognised by class);
 * - `latched` for an UNUSABLE NAME answer: the
 *     persona latches with the case "unusable recorded name", the refused
 *     operation "none" and the state unreadable, since this read, the
 *     path's last, read none (`latchOnUnusableName`; no further read), and
 *     the caller calls nothing more for it, as after a read that latched;
 *     with no latch installed nothing is latched and the answer is the same.
 * Where the answer is routed (`at.unusableNameRoutedIn`:
 *     the start sweep's post-run `get`s) nothing latches: the routed line
 *     is logged and the answer is `refused`, carrying the error;
 *   - `refused` for any other error, carried unchanged for the caller's
 * refusal handling (`refusalAt`) or its own row.
 *
 * A row read `ended` or `missing`, or `ErrSpawnNotFound`, also ends the
 * persona's kill-failure episode silently (`endKillFailureEpisodeOnRead`
 * ), and ends an old-life hold on `cscb_<key>`, with
 * its one end line; a row read in any other state keeps the hold, and its
 * `cwd` becomes the held directory (`noteOldLifeRowRead`).
 * While the persona holds a "this launch's row" record, the
 * read applies third end rule to it (`checkThisLaunchRowOnRead`).
 * A row read `waiting`, `working`, `ask_user` or `check_permission` ends the
 * persona's stuck-launch episode silently (`endStuckLaunchEpisodeOnRead`
 * ); `pending`, `ended`, `missing`, no row and a failed read
 * do not. The same live states settle the persona's resumed launch as
 * reported in, and `ended`, `missing` or no row as ended before it
 * (`settleResumeOnRead`).
 *
 * When `at.actGoes` answers that the caller has stopped once the `get`
 * settles (`ownRowActGoes`), nothing below is acted on: no
 * latch, no retired-entry clear, no episode or hold end and no routed line; the read
 * answers `row` with `latched` false, `absent`, or `refused` carrying the
 * error, after that check's one line.
 *
 * A row that is the key's own, read `waiting`, `working`, `ask_user` or
 * `check_permission` while the installed retired-key store has the key
 * recorded with its mark set, clears the key's entry, durably, whether or
 * not the key is configured and beside any latch the same read decides
 * (`clearRetiredEntryOnRead`). A `pending` row never clears.
 * The answer is the same whatever the clear did; a clear whose write fails
 * leaves the entry for the next qualifying read. With no store installed
 * nothing is cleared.
 *
 * Log lines (no line carries a token: the note and the instance id are
 * agent-director's text, rendered by `renderLogMessageText`, and an
 * UNUSABLE NAME answer by the redacting describer):
 *
 * [slack] <site>: <what> for <ref>: its row reads pending with no launch start (state=pending) — <outcome>; nothing more is called for it
 * [slack] <site>: <what> for <ref>: its row carries the liveness note provenance_conflict (state=<state>) — <outcome>; nothing more is called for it
 * [slack] <site>: <what> for <ref>: <failure> — UNUSABLE NAME: <outcome>; nothing more is called for it
 * [slack] <site>: <what> for <ref>: <failure> — UNUSABLE NAME met in <context>: routed to the server log; nothing latches
 * [slack] <site>: <what> for <ref>: its row carries the liveness note provenance_conflict, but <why> — the note is not applied
 * [slack] <site>: <what> for <ref>: its row carries the liveness note "<note>", which latches no one — going on
 *
 * where `<outcome>` is `the persona latched`, `the persona relatched`, `the
 * persona was already latched with this case`, `no latch is installed, so
 * nothing is latched` or `latching the persona failed: <error>`, and `<why>`
 * is `no configured-persona query is installed`, `the configured-persona
 * query failed: <error>`, `persona=<key> is not a persona of the applied
 * configuration` or `the row is not the persona's own
 * (instance_id="<id>")`. A row with no note logs nothing. The
 * "latches no one" line is logged once per note for a persona and again only
 * when the note on its row changes (`nonLatchingNoteLogged`). Never throws.
 */
/** Shared gate, installed by main before any launch. */
let deliveryLifecycle: DeliveryLifecycle | undefined
const standaloneReconnectInputs = new Map<string, ReconnectInput>()
export interface SubmissionInputServices {
  readonly holds: AdInputHoldStore
  /** Load newly configured personas before any input or connected shortcut. */
  readonly prepare?: (key: string) => void
  readonly released?: (key: string) => void
  readonly notify: (key: string, text: string) => void
  readonly log: (line: string) => void
}
let submissionInputServices: SubmissionInputServices | undefined
const submissionHolds = new Map<string, SubmissionUnconfirmedFacts>()
export function setSubmissionInputServices(value: SubmissionInputServices | undefined): void { submissionInputServices = value; submissionHolds.clear() }
export function prepareSubmissionInput(key: string): void { submissionInputServices?.prepare?.(key) }
const unknownInputFacts = (): SubmissionUnconfirmedFacts => ({ kind: 'unknown', step: 'text', keysSent: 'unknown', issue: 'missing-details', next: 'hold-and-read' })
function observeSubmissionLaunch(key: string, row: Pick<GetResult, 'instance_id' | 'started_at' | 'session_id' | 'state' | 'launch_started_at'>, beforeRead: AdInputHoldReading | undefined): void {
  const services = submissionInputServices
  if (!services || !beforeRead) return
  const launchHoldObservation = services.holds.observeLaunch(key, { instanceId: row.instance_id, state: row.state, rowStartedAt: row.started_at, sessionId: row.session_id, launchStartedAt: row.launch_started_at }, beforeRead)
  if (launchHoldObservation.ok && launchHoldObservation.value === 'cleared') {
    submissionHolds.delete(key); deliveryLifecycle?.releaseInput(key); deliveryLifecycle?.clearReconnectInput(key)
    services.released?.(key)
    services.log(buildAdInputHoldClearedLine(keyRef(key), 'new-launch'))
  }
}
function heldInputAnswer(key: string): ReconnectResult | undefined {
  const reading = submissionInputServices?.holds.get(key)
  if (reading && (reading.kind === 'blocked' || (reading.kind === 'record' && reading.record.step === 'uncertain'))) {
    deliveryLifecycle?.holdInput(key)
    return { outcome: 'input-unconfirmed', facts: submissionHolds.get(key) ?? unknownInputFacts() }
  }
  if (submissionHolds.has(key) || deliveryLifecycle?.inputHeld(key)) return { outcome: 'input-unconfirmed', facts: submissionHolds.get(key) ?? unknownInputFacts() }
}
function holdSubmissionInput(key: string, facts: SubmissionUnconfirmedFacts): ReconnectResult {
  submissionHolds.set(key, facts); deliveryLifecycle?.holdInput(key)
  const services = submissionInputServices
  if (services) services.notify(key, buildAdInputHoldNotice(oldLifeAppliedPersona(key) ?? { key }, services.holds.path(key)))
  return { outcome: 'input-unconfirmed', facts }
}

export function setDeliveryLifecycle(value: DeliveryLifecycle | undefined): void {
  deliveryLifecycle = value
  setOutageEligibilityQuery(personaEligibilityQuery, key => !deliveryLifecycle || deliveryLifecycle.active(key))
  standaloneReconnectInputs.clear()
  if (!value) { submissionHolds.clear(); _resetRunningAgents() }
}

/** Reconnect callers share the lifecycle that receives authoritative row observations. */
export function getDeliveryLifecycle(): DeliveryLifecycle | undefined { return deliveryLifecycle }

/** Delivery reads retain row/pane classification without opening a recovery episode. */
export async function handleDeliveryReadError(key: string, error: unknown, verb: 'get' | 'read-pane'): Promise<void> {
  if (isInvalidFlagsError(error)) { await classifyWithInvalidFlagsRecheck(error); return }
  const at = { site: 'delivery engine', what: verb }
  if (verb === 'get') { applyOwnRowStatusStep(key, { thrown: error }, at); return }
  const cls = classifyAdError(error).errorClass
  if (cls === AD_ERROR_CLASS_CONFLICT) latchOnConflict(key, error, REFUSED_OPERATION_NEXT_CHECK_OR_RECOVERY, LATCH_ROW_STATE_UNREADABLE)
  if (cls === AD_ERROR_CLASS_UNUSABLE_NAME) latchOnUnusableNameRead(key, error, at)
}

/** Apply own-row rules and record upgrade provenance from a fresh delivery-client reading. */
export function applyDeliveryOwnRowRead(key: string, row: GetResult): boolean {
  // The engine already applied custody with its pre-request snapshot. This
  // callback has no request provenance and must not reapply the observation.
  busySendNoticeCoverage.set(key, isCoveredRow(row))
  const at = { site: 'delivery engine', what: 'get' }
  endKillFailureEpisodeOnRead(key, { state: row.state })
  endStuckLaunchEpisodeOnRead(key, row.state)
  settleResumeOnRead(key, { state: row.state }, at)
  noteOldLifeRowRead(personaInstanceId(key), { kind: OLD_LIFE_ROW_READ_STATE, state: row.state, cwd: row.cwd }, oldLifeReadName(at))
  deliveryLifecycle?.observeRow(key, row)
  const latched = actOnOwnRowRead(key, row, at, true) !== undefined
  checkThisLaunchRowOnRead(key, { state: row.state, launchStartedAt: row.launch_started_at }, latched, at)
  if (!latched && row.instance_id === personaInstanceId(key)) noteTagPromptReading(key, row)
  return latched
}
/** Use the existing reconnect classifier for delivery call errors without
 * treating a possibly pending row as a dead session. */
export async function handleDeliveryKeyError(key: string, error: unknown, row: GetResult): Promise<void> {
  if (isInvalidFlagsError(error)) { await classifyWithInvalidFlagsRecheck(error); return }
  if (isAdErrorInstance(error, ErrSpawnNotInteractive) || isAdErrorInstance(error, ErrSpawnNotFound)) return
  await reconnectAnswerTo(key, latchRowStateRead(row.state), keyRef(key), error)
}

/** Continue a delivery key's GONE through the checked live-row sequence,
 * even when the launch's reconnect deferred before that key completed.
 * The engine retains ownership on false; no restart-delay policy applies
 * to completing this recovery of the existing launch. */
export function recoverDeliveryGone(key: string, row: GetResult): boolean {
  const life = deliveryLifecycle, persona = configuredPersonaForDelivery(key)
  if (!persona || !life?.active(key) || !life.matchesRow(key, row) || life.owner(key) !== 'free' ||
      row.instance_id !== personaInstanceId(key) || isKnownUnapplied(key) || !personaUpNow(key) ||
      personaLatchedNow(key) || heldGateReadingOf(key) !== undefined || waitsOnKillFailedHold(key) ||
      isOwnRowOldLifeHeld(key) || isLaunchInFlight(key) || isAtCap(key, RESTART_FAILURE_CAP)) return false
  const flags = getOutageFlags(key)
  if (flags.has('tmux-unavailable') || flags.has('ad-config-malformed')) return false
  if (holdLaunchIfConfigDirUnresolvable(persona) || oldLifeHoldStep(persona, 'delivery recovery', personaRef(persona))) return false
  const { startAnswer } = startRecoverySequence({ persona, ref: personaRef(persona) }, latchRowStateRead(row.state), true, false)
  return startAnswer === LIVE_ROW_START_STARTED || startAnswer === LIVE_ROW_START_ALREADY_RUNNING
}

export async function readPersonaOwnRow(key: string, at: OwnRowReadSite): Promise<OwnRowRead> {
  if (!at.oldLife && !personaEligibleNow(key)) return { kind: OWN_ROW_READ_SKIPPED }
  const launchWindow = launchCallWindowOf(key)
  const runningAgentRead = beginRunningAgentRead(key)
  const inputHoldBeforeRead = submissionInputServices?.holds.get(key)
  let row: GetResult
  try {
    row = await withOutageDetection(key, undefined, 'get', (client) =>
      client.get({ instance_id: personaInstanceId(key) }),
      {
        ...(at.oldLife ? { oldLife: true as const, armsNothing: { personaConfigured: () => !isKnownUnapplied(key) } } : {}),
        runningAgentReadGoes: () => {
          try { return runningAgentRead.current() && (at.actGoes?.() ?? true) && (!deliveryLifecycle || deliveryLifecycle.active(key)) }
          catch { return false }
        },
      },
    )
  } catch (err) {
    if (!at.oldLife && (err instanceof PersonaEligibilityChanged || !personaEligibleNow(key))) return { kind: OWN_ROW_READ_SKIPPED }
    // an answer that settles after the caller stopped is not acted on.
    if (!ownRowActGoes(key, at)) {
      if (at.oldLife && isAdErrorInstance(err, ErrSpawnNotFound)) {
        noteOldLifeRowRead(personaInstanceId(key), { kind: OLD_LIFE_ROW_READ_NO_ROW }, oldLifeReadName(at))
      }
      return isAdErrorInstance(err, ErrSpawnNotFound) ? { kind: OWN_ROW_READ_ABSENT } : { kind: OWN_ROW_READ_REFUSED, error: err }
    }
    if (isAdErrorInstance(err, ErrSpawnNotFound)) {
      if (runningAgentRead.current()) forgetRunningAgent(key)
      if (deliveryLifecycle?.active(key)) deliveryLifecycle.observeRow(key, { state: 'missing' })
      // the row is gone; the kill-failure episode ends.
      endKillFailureEpisodeOnRead(key, { thrown: err })
      // a resumed launch whose row is gone ended before reporting in.
      settleResumeOnRead(key, { thrown: err }, at)
      // no row ends an old-life hold on it.
      noteOldLifeRowRead(personaInstanceId(key), { kind: OLD_LIFE_ROW_READ_NO_ROW }, oldLifeReadName(at))
      // rule 3: no row is no longer this launch's row.
      checkThisLaunchRowOnRead(key, THIS_LAUNCH_ROW_READ_ABSENT, false, at)
      return { kind: OWN_ROW_READ_ABSENT }
    }
    if (at.unusableNameRoutedIn !== undefined) {
      // routed, so nothing latches; carried as a failed read.
      if (isUnusableNameError(err)) logUnusableNameRouted(key, at, at.unusableNameRoutedIn, err)
      return { kind: OWN_ROW_READ_REFUSED, error: err }
    }
    if (latchOnUnusableNameRead(key, err, at)) return { kind: OWN_ROW_READ_LATCHED }
    return { kind: OWN_ROW_READ_REFUSED, error: err }
  } finally {
    runningAgentRead.finish()
  }
  if (!at.oldLife && !personaEligibleNow(key)) return { kind: OWN_ROW_READ_SKIPPED }
  // a row that settles after the caller stopped is not acted on.
  if (!ownRowActGoes(key, at)) {
    if (at.oldLife) noteOldLifeRowRead(personaInstanceId(key), { kind: OLD_LIFE_ROW_READ_STATE, state: row.state, cwd: row.cwd }, oldLifeReadName(at))
    return { kind: OWN_ROW_READ_ROW, row, latched: false }
  }
  observeSubmissionLaunch(key, row, inputHoldBeforeRead)
  busySendNoticeCoverage.set(key, isCoveredRow(row))
  // a row read `ended` or `missing` ends the kill-failure episode.
  endKillFailureEpisodeOnRead(key, { state: row.state })
  // a row read live out of `pending` ends the stuck-launch episode.
  endStuckLaunchEpisodeOnRead(key, row.state)
  // a row read live out of `pending` reported in; one read finished
  // ended its resumed launch before it did.
  settleResumeOnRead(key, { state: row.state }, at)
  // a row read `ended` or `missing` ends an old-life hold on
  // it, and a live one's `cwd` becomes the held directory.
  noteOldLifeRowRead(personaInstanceId(key), { kind: OLD_LIFE_ROW_READ_STATE, state: row.state, cwd: row.cwd }, oldLifeReadName(at))
  deliveryLifecycle?.observeRow(key, row)
  const latched = actOnOwnRowRead(key, row, at, true) !== undefined
  // rule 3, this launch's row read live other than `pending` ends the condition.
  checkThisLaunchRowOnRead(key, { state: row.state, launchStartedAt: row.launch_started_at }, latched, at)
  if (!latched) recordReturnedOwnLaunchOnRead(key, row, launchWindow)
  return { kind: OWN_ROW_READ_ROW, row, latched }
}

/**
 * The shared own-row read's act step over a row of persona `key` already read: a `get` row
 * (`readPersonaOwnRow`) or a `list` row (the start sweep's latch pass,
 * `latchFromListedRows`). One code path for both: the same latch record
 * (case, refused operation, recorded state as the row carries it, quoted
 * session `slack_bot_<key>`, no description line), the same notice per latch
 * episode and the same clear, with the lines `readPersonaOwnRow` documents,
 * headed by `at` (`applyOwnRowRules`). `clearRetiredEntry` false leaves the
 * retired-key entry clear out of this read: the start sweep's
 * `list` row of a key the same sweep records as retired, whose recording
 * clears its mark instead. A row that is not `key`'s own, or the
 * own row of a key the configured-persona query does not count, latches no
 * one. Makes no agent-director call. Answers the latch decision this read
 * acted on when it latched the persona (or would have, with no latch
 * installed or a `set` that threw), else undefined. Never throws.
 */
function actOnOwnRowRead(key: string, row: RowReadRow, at: OwnRowReadSite, clearRetiredEntry: boolean): RowReadLatchDecision | undefined {
  try {
    return applyOwnRowRules(key, row, at, clearRetiredEntry)
  } catch (err) {
    // Not reached (every step below is guarded); a throw reads the row with no latch.
    console.error(`${ownRowReadHead(key, at)}: applying the note rule failed: ${describeThrownValue(err)}`)
    return undefined
  }
}

/**
 * The one line for an UNUSABLE NAME answer to a `get` made where it is
 * routed (`OwnRowReadSite.unusableNameRoutedIn`, `context`):
 * a server-log line, nothing latched or posted.
 * The answer through the redacting describer.
 *
 * [slack] <site>: <what> for <ref>: <failure> — UNUSABLE NAME met in <context>: routed to the server log; nothing latches
 */
function logUnusableNameRouted(key: string, at: OwnRowReadSite, context: string, err: unknown): void {
  console.error(
    `${ownRowReadHead(key, at)}: ${describeAdFailureForLog(err)} — UNUSABLE NAME met in ${context}: routed to the server log; nothing latches`,
  )
}

/** `[slack] <site>: <what> for <ref>`. */
function ownRowReadHead(key: string, at: OwnRowReadSite): string {
  return `[slack] ${at.site}: ${at.what} for ${at.ref ?? keyRef(key)}`
}

/**
 * The last non-latching liveness note logged for each persona's own row
 * (`applyOwnRowRules`): the "latches no one" line is logged once per note and
 * again only when the note on the persona's row changes. A read of the row
 * with no note or the latching note forgets it, so the note's return is
 * logged again. Forgotten with the persona's not-connected episode
 * (`forgetNotConnectedEpisode`, run when it is torn down) and by
 * `_resetNotConnectedEpisodes`.
 */
const nonLatchingNoteLogged = new Map<string, string>()

/**
 * The row-read rule on `row`, read for persona `key`: asks `decideOwnRowRead` for every row read; on a clear
 * decision (only when `clear` is true) first clears the persona's
 * retired-key entry through the store (`clearRetiredEntryOnRead`
 *), before any latch handling, changing nothing the read answers;
 * then latches the persona on a latch decision (`latchFromRowRead`) with the
 * line naming why (`rowReadLatchReason`), and otherwise logs the read's note
 * line, if any (a non-latching note's line once per note,
 * `nonLatchingNoteLogged`). Answers the latch decision when the read latched
 * the persona (or would have, with no latch installed or a `set` that
 * threw), else undefined. Never throws.
 */
function applyOwnRowRules(key: string, row: RowReadRow, at: OwnRowReadSite, clear: boolean): RowReadLatchDecision | undefined {
  const configured = configuredReadingOf(key)
  const decision = decideOwnRowRead({
    key,
    row,
    configured: configured.configured,
    retiredMarked: clear ? retiredMarkOf(key) : false,
  })
  // the clear applies beside any latch this read decides, and changes nothing the read answers.
  if (decision.clearRetiredEntry !== undefined) clearRetiredEntryOnRead(key, decision.clearRetiredEntry, at)
  const note: unknown = row.liveness_note
  const hasNote = note !== undefined && note !== null && note !== ''
  if (!hasNote || isLatchingLivenessNote(note)) nonLatchingNoteLogged.delete(key)
  if (decision.latch !== undefined) {
    const outcome = latchFromRowRead(key, decision.latch)
    console.error(
      `${ownRowReadHead(key, at)}: ${rowReadLatchReason(decision.latch)} (state=${describeLatchRowState(decision.latch.rowState)}) — ${outcome}; nothing more is called for it`,
    )
    return decision.latch
  }
  if (!hasNote) return undefined
  if (!isLatchingLivenessNote(note)) {
    const noteText = String(note)
    if (nonLatchingNoteLogged.get(key) !== noteText) {
      nonLatchingNoteLogged.set(key, noteText)
      console.error(
        `${ownRowReadHead(key, at)}: its row carries the liveness note ${JSON.stringify(renderLogMessageText(note))}, which latches no one — going on`,
      )
    }
    return undefined
  }
  const why = !isPersonaOwnRow(row, key)
    ? `the row is not the persona's own (instance_id=${JSON.stringify(renderLogMessageText(row.instance_id))})`
    : configured.why
  console.error(
    `${ownRowReadHead(key, at)}: its row carries the liveness note ${LATCHING_LIVENESS_NOTE}, but ${why} — the note is not applied`,
  )
  return undefined
}

/** Why a row read latched, for the shared `get` read's latch line. */
function rowReadLatchReason(latch: RowReadLatchDecision): string {
  return latch.latchCase === LATCH_CASE_LAUNCH_START_NOT_RECORDED
    ? 'its row reads pending with no launch start'
    : `its row carries the liveness note ${LATCHING_LIVENESS_NOTE}`
}

/**
 * Whether persona `key` counts as configured for the row-read rule, and, when
 * it does not, why (for the not-applied line). No query installed, or one
 * that throws, counts as not configured. Never throws.
 */
function configuredReadingOf(key: string): { configured: boolean; why: string } {
  const query = configuredPersonaQuery
  if (query === undefined) return { configured: false, why: 'no configured-persona query is installed' }
  try {
    return query(key) === true
      ? { configured: true, why: '' }
      : { configured: false, why: `${keyRef(key)} is not a persona of the applied configuration` }
  } catch (err) {
    return { configured: false, why: `the configured-persona query failed: ${describeThrownValue(err)}` }
  }
}

/** The latch line's outcome text for each set outcome. */
const LATCH_SET_OUTCOME_TEXT: Readonly<Record<ConflictLatchSetOutcome, string>> = Object.freeze({
  [CONFLICT_LATCH_SET_LATCHED]: 'the persona latched',
  [CONFLICT_LATCH_SET_RELATCHED]: 'the persona relatched',
  [CONFLICT_LATCH_SET_SAME_CASE]: 'the persona was already latched with this case',
})

/**
 * Latch persona `key` from a latch decision over one of its own row reads
 * the installed latch's `set`. For "launch start not
 * recorded" its input is the latch's own
 * (`launchStartNotRecordedSetInput`, with the decision's row state); for a
 * `provenance_conflict` note it is `decision`'s case, refused operation and
 * row state. Either way the session is `slack_bot_<key>` and there is no
 * description, so a CONFLICT notice has no "agent-director said" line
 * A persona latched with another case relatches with this
 * one, and the notice reaction posts its one new post. Answers the latch
 * line's outcome text. Never throws.
 */
function latchFromRowRead(key: string, decision: RowReadLatchDecision): string {
  const latch = conflictLatch
  if (latch === undefined) return LATCH_OUTCOME_NO_LATCH
  try {
    const outcome = latch.set(
      key,
      decision.latchCase === LATCH_CASE_LAUNCH_START_NOT_RECORDED
        ? launchStartNotRecordedSetInput(key, decision.rowState)
        : {
            latchCase: decision.latchCase,
            refusedOperation: decision.refusedOperation,
            rowState: decision.rowState,
            sessionName: personaTmuxSessionName(key),
          },
    )
    return LATCH_SET_OUTCOME_TEXT[outcome] ?? 'the persona latched'
  } catch (err) {
    return `latching the persona failed: ${describeThrownValue(err)}`
  }
}

/**
 * An own-row read's (`get` or `status`) thrown `err` for persona `key`
 * when it is UNUSABLE NAME, latch the persona
 * (`latchOnUnusableName`) with the state unreadable, since the read that met
 * it read no state and no further read is made, log one line, and answer
 * true; false for any other value, with nothing done. Never throws.
 *
 * [slack] <site>: <what> for <ref>: <failure> — UNUSABLE NAME: <outcome>; nothing more is called for it
 */
function latchOnUnusableNameRead(key: string, err: unknown, at: OwnRowReadSite): boolean {
  if (!isUnusableNameError(err)) return false
  logUnusableNameRead(key, at, err, latchOnUnusableName(key, err, LATCH_ROW_STATE_UNREADABLE))
  return true
}

/** `latchOnUnusableNameRead`'s one line, with `outcome` (what became of the latch); the answer through the redacting describer. */
function logUnusableNameRead(key: string, at: OwnRowReadSite, err: unknown, outcome: string): void {
  console.error(
    `${ownRowReadHead(key, at)}: ${describeAdFailureForLog(err)} — UNUSABLE NAME: ${outcome}; nothing more is called for it`,
  )
}

// ---------------------------------------------------------------------------
// The own-row `status` step and the shared own-row `status` read
// ---------------------------------------------------------------------------

/**
 * One `status` answer from persona P's own row, for the own-row `status`
 * step: the result it returned, or the value it threw. The result is the
 * one the client returned, passed whole: its `launch_started_at` (raw) is
 * what the launch-start decision reads, so a
 * caller that rebuilt the result from its `state` alone would make a
 * `pending` row with a launch start read as one with none.
 */
export type OwnRowStatusAnswer =
  | { readonly result: StatusResult }
  | { readonly thrown: unknown }


export function applyOwnRowStatusStep(key: string, answer: OwnRowStatusAnswer, at: OwnRowReadSite, inputHoldBeforeRead?: AdInputHoldReading): boolean {
  try {
    if (!('thrown' in answer)) {
      // Status has no row/session identity. With request provenance it can
      // save a finished fact, but only a later full row can prove new life.
      if (inputHoldBeforeRead && ownRowActGoes(key, at)) submissionInputServices?.holds.observeLaunch(key, { state: answer.result.state }, inputHoldBeforeRead)
      deliveryLifecycle?.observeRow(key, answer.result)
    }
    // a row read `ended` or `missing`, or gone, ends
    // the persona's kill-failure episode, whoever made the call.
    endKillFailureEpisodeOnRead(key, 'thrown' in answer ? { thrown: answer.thrown } : { state: answer.result.state })
    // a row read live out of `pending` ends the stuck-launch
    // episode, whoever made the call.
    if (!('thrown' in answer)) endStuckLaunchEpisodeOnRead(key, answer.result.state)
    // a row read live out of `pending` reported in; one read finished,
    // or gone, ended its resumed launch before it did; whoever made the call.
    settleResumeOnRead(key, 'thrown' in answer ? { thrown: answer.thrown } : { state: answer.result.state }, at)
    // a row read `ended` or `missing`, or gone, ends an
    // old-life hold on it, whoever made the call.
    noteOldLifeStatusAnswer(key, answer, at)
    if ('thrown' in answer) {
      // rule 3: no row is no longer this launch's row.
      if (isAdErrorInstance(answer.thrown, ErrSpawnNotFound)) {
        if (deliveryLifecycle?.active(key)) deliveryLifecycle.observeRow(key, { state: 'missing' })
        checkThisLaunchRowOnRead(key, THIS_LAUNCH_ROW_READ_ABSENT, false, at)
      }
      return latchOnUnusableNameRead(key, answer.thrown, at)
    }
    const row = { ...answer.result, instance_id: personaInstanceId(key) }
    const decision = decideOwnRowRead({
      key,
      row,
      configured: configuredReadingOf(key).configured,
      retiredMarked: retiredMarkOf(key),
    })
    // the clear applies beside any latch this read decides, and changes nothing the step answers.
    if (decision.clearRetiredEntry !== undefined) clearRetiredEntryOnRead(key, decision.clearRetiredEntry, at)
    // rule 3, this launch's row read live other than `pending` ends the condition.
    checkThisLaunchRowOnRead(
      key,
      { state: answer.result.state, launchStartedAt: answer.result.launch_started_at },
      decision.latch !== undefined,
      at,
    )
    if (decision.latch === undefined) return false
    const outcome = latchFromRowRead(key, decision.latch)
    console.error(
      `${ownRowReadHead(key, at)}: its row read latches the persona (case=${decision.latch.latchCase}, state=${describeLatchRowState(decision.latch.rowState)}) — ${outcome}; nothing more is called for it`,
    )
    return true
  } catch (err) {
    // Not reached (every step above is guarded); a throw latches nothing.
    console.error(`${ownRowReadHead(key, at)}: applying the own-row rules failed: ${describeThrownValue(err)}`)
    return false
  }
}

/** `readPersonaOwnRowStatus` read a state. */
export const OWN_ROW_STATUS_STATE = 'state'
/** `readPersonaOwnRowStatus`'s `status` answered `ErrSpawnNotFound`: the row is absent. */
export const OWN_ROW_STATUS_ABSENT = 'absent'
/** `readPersonaOwnRowStatus`'s `status` failed with any other error that latched nothing, carried unchanged. */
export const OWN_ROW_STATUS_REFUSED = 'refused'
/** `readPersonaOwnRowStatus`'s answer latched the persona (`applyOwnRowStatusStep`). */
export const OWN_ROW_STATUS_LATCHED = 'latched'
/** Local service eligibility ended; no state or AD failure is implied. */
export const OWN_ROW_STATUS_SKIPPED = 'skipped'

/** What one shared own-row `status` read answers (`readPersonaOwnRowStatus`). */
export type OwnRowStatusRead =
  | { readonly kind: typeof OWN_ROW_STATUS_STATE; readonly state: string; readonly launchStartedAt?: string }
  | { readonly kind: typeof OWN_ROW_STATUS_ABSENT }
  | { readonly kind: typeof OWN_ROW_STATUS_REFUSED; readonly error: unknown }
  /** `rowState`: what the read gave, as a latch records it (unreadable for a thrown answer). */
  | { readonly kind: typeof OWN_ROW_STATUS_LATCHED; readonly rowState: LatchRowState }
  | { readonly kind: typeof OWN_ROW_STATUS_SKIPPED }


export async function readPersonaOwnRowStatus(key: string, at: OwnRowReadSite): Promise<OwnRowStatusRead> {
  if (!personaEligibleNow(key)) return { kind: OWN_ROW_STATUS_SKIPPED }
  // The result whole, so the step reads its launch start.
  const inputHoldBeforeRead = submissionInputServices?.holds.get(key)
  let result: StatusResult
  try {
    result = await withOutageDetection(key, undefined, 'status', (client) =>
      client.status({ instance_id: personaInstanceId(key) }),
    )
  } catch (err) {
    if (err instanceof PersonaEligibilityChanged || !personaEligibleNow(key)) return { kind: OWN_ROW_STATUS_SKIPPED }
    if (applyOwnRowStatusStep(key, { thrown: err }, at)) return { kind: OWN_ROW_STATUS_LATCHED, rowState: LATCH_ROW_STATE_UNREADABLE }
    return isAdErrorInstance(err, ErrSpawnNotFound)
      ? { kind: OWN_ROW_STATUS_ABSENT }
      : { kind: OWN_ROW_STATUS_REFUSED, error: err }
  }
  if (!personaEligibleNow(key)) return { kind: OWN_ROW_STATUS_SKIPPED }
  if (applyOwnRowStatusStep(key, { result }, at, inputHoldBeforeRead)) {
    return { kind: OWN_ROW_STATUS_LATCHED, rowState: latchRowStateRead(result.state) }
  }
  const launchStartedAt = pendingLaunchStartOf(result)
  return launchStartedAt === undefined
    ? { kind: OWN_ROW_STATUS_STATE, state: result.state }
    : { kind: OWN_ROW_STATUS_STATE, state: result.state, launchStartedAt }
}

// ---------------------------------------------------------------------------
// The shared read-pane of a persona's own row
// ---------------------------------------------------------------------------

/** What `readPersonaOwnPane` is asked to read, and for whom. */
export interface PersonaPaneReadRequest {
  /** Trailing pane lines to read for an outcome-only probe. */
  readonly nLines: number
  /**
   * The row state the calling path last read, which a latch
   * set on the read's CONFLICT or UNUSABLE NAME answer records.
   */
  readonly lastRead: LatchRowState
  /** A short site label, the head of the reader's latch line. */
  readonly site: string

}

/**
 * What `readPersonaOwnPane` answers: a pane-read outcome other than CONFLICT
 * or UNUSABLE NAME, which the reader always answers as `PANE_READ_LATCHED`
 * with the failure as its `cause`.
 */
export type OwnPaneReadOutcome = Exclude<PaneReadOutcome, PaneReadConflict | PaneReadUnusableName> | { kind: 'skipped' }


export async function readPersonaOwnPane(key: string, request: PersonaPaneReadRequest): Promise<OwnPaneReadOutcome> {
  if (!personaEligibleNow(key)) return { kind: 'skipped' }
  if (personaLatchedNow(key)) return PANE_READ_NOT_READ_LATCHED
  let failure: PaneReadFailure
  try {
    const instance_id = personaInstanceId(key)
    await withOutageDetection(key, undefined, 'read-pane', (client) =>
      client.readPane(
        { instance_id, n_lines: request.nLines },
      ),
    )
    return personaEligibleNow(key) ? { kind: PANE_READ_PANE } : { kind: 'skipped' }
  } catch (err) {
    if (!personaEligibleNow(key)) return { kind: 'skipped' }
    failure = isInvalidFlagsError(err) ? await paneReadInvalidFlagsFailure(key, request, err) : paneReadFailureOf(err)
  }
  if (failure.kind === PANE_READ_CONFLICT) {
    logPaneReadLatch(key, request, failure, latchOnConflict(key, failure.error, REFUSED_OPERATION_NEXT_CHECK_OR_RECOVERY, request.lastRead))
    return { kind: PANE_READ_LATCHED, cause: failure }
  }
  if (failure.kind === PANE_READ_UNUSABLE_NAME) {
    logPaneReadLatch(key, request, failure, latchOnUnusableName(key, failure.error, request.lastRead))
    return { kind: PANE_READ_LATCHED, cause: failure }
  }
  return failure
}

/**
 * `readPersonaOwnPane`'s answer for an `ErrInvalidFlags` (
 * `read-pane` gives it no meaning): exactly one immediate version re-check
 * through the `ErrInvalidFlags` step (`classifyWithInvalidFlagsRecheck`,
 * a stop it decides ends the process as the re-check
 * defines), then the UNCLASSIFIED outcome with the step's class and the
 * error's redacted description. When the re-check decided the stop, the
 * outcome carries the stop mark `stopping: true` and nothing
 * is reported. Otherwise the outcome takes UNCLASSIFIED row through
 * the outage state's site entry (`reportUnclassifiedAtSite`: inside a launch
 * or recovery attempt for the persona it arms the retry timer with the
 * UNCLASSIFIED cause and reports the persona's unclassified-error episode;
 * outside one it does nothing), since the wrapper's own report took the
 * value as STATE and reported nothing. One line, built from the
 * classification's rendered fields:
 *
 * [slack] <site>: pane read for persona=<key> answered <classification> — UNCLASSIFIED after one immediate agent-director version re-check: <answer>
 *
 * Never throws.
 */
async function paneReadInvalidFlagsFailure(
  key: string,
  request: PersonaPaneReadRequest,
  err: InvalidFlagsError,
): Promise<PaneReadUnclassified> {
  const step = await classifyWithInvalidFlagsRecheck(err)
  const stopping = step.recheck.kind === RECHECK_OUTCOME_STOP
  if (!stopping) reportUnclassifiedAtSite(key, err, 'read-pane', step.classification)
  console.error(
    `[slack] ${request.site}: pane read for ${keyRef(key)} answered ${describeAdErrorClassification(step.classification)} — UNCLASSIFIED after one immediate agent-director version re-check: ${step.recheck.kind}`,
  )
  const outcome: PaneReadUnclassified = {
    kind: PANE_READ_UNCLASSIFIED,
    errorClass: step.classification.errorClass,
    description: describeAgentDirectorFailure(err),
  }
  return stopping ? { ...outcome, stopping: true } : outcome
}

/** `readPersonaOwnPane`'s one line for a latch it set (`outcome`: what became of the latch). */
function logPaneReadLatch(
  key: string,
  request: PersonaPaneReadRequest,
  cause: PaneReadConflict | PaneReadUnusableName,
  outcome: string,
): void {
  const label = cause.kind === PANE_READ_CONFLICT ? 'CONFLICT' : 'UNUSABLE NAME'
  console.error(
    `[slack] ${request.site}: pane read refused for ${keyRef(key)}: ${cause.description} — ${label}: ${outcome}; ` +
      `nothing is typed and nothing more is called for it`,
  )
}

// ---------------------------------------------------------------------------
// The pending-row rule's own-row read
// ---------------------------------------------------------------------------

/** The site label of the pending-row rule's own calls and lines. */
export const PENDING_ROW_RULE_SITE = 'pendingRowRule'

/** Who reads, in the own-row lines of the pending-row rule's `get` (the persona's ref is added). */
export const PENDING_ROW_RULE_GET_SITE: OwnRowReadSite = Object.freeze({ site: PENDING_ROW_RULE_SITE, what: 'pending-row rule get' })

/**
 * Latch persona `key` on the thrown CONFLICT `err` through the installed
 * latch's CONFLICT entry (`setFromConflict`) with `operation`
 * and `rowState`. Answers the latch line's outcome text: the set's outcome,
 * that no latch is installed, `notConfiguredLatchOutcome`'s with nothing set
 * for a persona no longer in the applied configuration and outside its open
 * teardown window (`latchEntryConfigured`), or that latching
 * failed and what it threw. Logs nothing; never throws.
 */
function latchOnConflict(key: string, err: unknown, operation: RefusedOperation, rowState: LatchRowState): string {
  const latch = conflictLatch
  if (latch === undefined) return LATCH_OUTCOME_NO_LATCH
  if (!latchEntryConfigured(key)) return notConfiguredConflictOutcome(err, operation)
  try {
    return conflictSetOutcomeText(latch.setFromConflict(key, err, { refusedOperation: operation, rowState }))
  } catch (setErr) {
    return `latching the persona failed: ${describeThrownValue(setErr)}`
  }
}


export type NotConnectedNotice = (
  | { reason: 'agent-managed' }
  | { reason: 'blocked-on-prompt'; autoRestartDisabled: boolean }
  | { reason: 'auto-restart-disabled'; cause: string }) & { covered?: boolean }

// Notice wording only. Sending/reconnect always reads capability fresh.
const busySendNoticeCoverage = new Map<string, boolean>()
const reconnectCovered = createCoveredReconnect()
let coveredReconnectRefusals: CoveredReconnectRefusals | undefined

/** Install the server's refusal tracker over its shared persona notice episodes. */
export function setCoveredReconnectRefusals(value: CoveredReconnectRefusals | undefined): void { coveredReconnectRefusals = value }

/**
 * Personas whose not-connected notice was raised in the current episode
 * The episode ends when the persona's MCP session registers again,
 * when the health check finds it deliverable again, or when the persona is
 * torn down (`forgetNotConnectedEpisode`).
 */
const notConnectedNoticeRaised = new Set<string>()

/**
 * Raise the not-connected notice for persona `key`, at most once per
 * episode, through the persona notifier: its session runs, but it is not
 * connected to this server and CSCB will not reconnect it on its own. The
 * notice says why and what to do. Logs one line when it raises the notice and
 * returns whether it did; a second call in the same episode does nothing.
 */
export function notifyPersonaNotConnected(key: string, notice: NotConnectedNotice): boolean {
  if (notConnectedNoticeRaised.has(key)) return false
  notConnectedNoticeRaised.add(key)
  console.error(`[slack] session-manager: ${keyRef(key)} is not connected (${notice.reason}) — raising a not-connected notice`)
  sendPersonaNotice(key, buildNotConnectedNotice(key, { ...notice, covered: notice.covered ?? busySendNoticeCoverage.get(key) ?? false }, configuredPersonaForDelivery(key)?.name))
  return true
}

/**
 * The health check's report for an alive persona it would reconnect while
 * auto-restart is disabled: the `auto-restart-disabled` notice, once
 * per episode (`notifyPersonaNotConnected`), worded for why it is
 * undeliverable: its MCP connection is down.
 */
export function notifyDisconnectedWithAutoRestartDisabled(key: string): void {
  if (deliveryLifecycle?.deferred(key)) return
  notifyPersonaNotConnected(key, { reason: 'auto-restart-disabled', cause: 'its connection has been down on two health checks in a row' })
}

export function notifyAgentManagedNotConnected(key: string): void {
  if (!personaEligibleNow(key) || personaLatchedNow(key) || heldGateReadingOf(key) !== undefined || isOwnRowOldLifeHeld(key) || waitsOnKillFailedHold(key) || hasOpenKillFailureAlert(key)) return
  const profile = runningAgentProfileOf(key)
  if (profile?.recoversOwnMcpSession === true) notifyPersonaNotConnected(key, { reason: 'agent-managed' })
}


export function hasNotConnectedEpisode(key: string): boolean { return notConnectedNoticeRaised.has(key) }

export function forgetNotConnectedEpisode(key: string): void {
  busySendNoticeCoverage.delete(key)
  // Registration ends the notice episode, not an outstanding resume. Its
  // continuation must reconcile the new AD launch before any fresh pause.
  if (!deliveryLifecycle?.coveredReconnectRun(key)) reconnectCovered.forget(key)
  notConnectedNoticeRaised.delete(key)
  promptRowDeferredSince.delete(key)
  nonLatchingNoteLogged.delete(key)
}

/** Terminal uncertainty, never success or proof of failure. Check before AD calls. */
export function stopExpiredCoveredReconnect(key: string): boolean {
  const life = deliveryLifecycle, run = life?.coveredReconnectRun(key)
  if (!run?.resumeAttempt?.unknown) return false
  if (run.exhausted) return true
  const deadline = run.resumeAttempt.reconcileBy
  if (deadline === undefined || _now() < deadline || !life?.active(key)) return false
  coveredReconnectRefusals?.clear(key, run, 'resume reconciliation expired')
  run.exhausted = true
  // Keep the exhausted run as a tombstone until teardown or a new conversation.
  // A stale request cannot complete a newer identity that arrived during resume.
  if (run.request) life.finishCoveredReconnect(key, run.request)
  life.clearDeferred(key)
  console.error(`[slack] covered reconnect persona=${key}: recovery unconfirmed; automatic reconnect disabled`)
  sendPersonaNotice(key, buildCoveredRecoveryUnconfirmedNotice({ key, name: configuredPersonaForDelivery(key)?.name }))
  return true
}

/** Test-only seam: end every persona's not-connected episode (notice latches, deferral runs and logged liveness notes). */
export function _resetNotConnectedEpisodes(): void {
  clearNotConnectedEpisodes()
}

/** Shutdown and test reset: retire every notice/reconnect episode. */
export function clearNotConnectedEpisodes(): void {
  notConnectedNoticeRaised.clear()
  busySendNoticeCoverage.clear()
  reconnectCovered.clear()
  promptRowDeferredSince.clear()
  nonLatchingNoteLogged.clear()
}

/**
 * The not-connected notice body. The first line says what is wrong,
 * so a dry-run log line (which carries only the first line) keeps it; the
 * second says what to do and ends with human-only sentence
 * (`CONFLICT_NOTICE_HUMAN_ONLY_LINE`), since every variant names a command
 * The notifier adds the persona reference. The attach
 * command names the session exactly (`=slack_bot_<key>`): a bare name
 * would attach to a prefix neighbour's session (`slack_bot_dev_2` for
 * `slack_bot_dev`) once the persona's own is gone. Pure; exported for the
 * notice catalogue.
 */
export function buildNotConnectedNotice(key: string, notice: NotConnectedNotice, name?: string): string {
  if (notice.reason === 'agent-managed') return ":warning: *Not connected* — this persona's session is running, but its MCP connection to this server has stayed down across consecutive health checks since a delivery was confirmed. It cannot reply or use its Slack tools until it connects again. Its Agent reconnects on its next MCP call; CSCB keeps delivering queued messages without waiting for that connection.\nIf it stays disconnected, check server.log and the Bot's MCP configuration, then use CSCB's normal Bot restart procedure if needed."
  if (notice.covered) return buildCoveredRestartNotice({ key, name })
  const attach = `\`tmux attach -t ${tmuxExactSessionTarget(personaTmuxSessionName(key))}\``
  const reconnect = `\`/mcp reconnect ${MCP_SERVER_NAME}\``
  if (notice.reason === 'blocked-on-prompt') {
    const after = notice.autoRestartDisabled
      ? `Automatic restarts are disabled (\`session_restart_delay\` is 0): if it is still not connected once its turn ends, type ${reconnect} there or restart the server.`
      : `Once it is answered, CSCB reconnects it when it can tell the session is idle again (agent-director reports it waiting); if it stays disconnected, type ${reconnect} there.`
    return (
      `:warning: *Waiting on a prompt* — this persona is not connected to this server, and its session shows a prompt or dialog in its terminal that no one has answered. CSCB never types into a prompt, so it won't reconnect the persona while the prompt is up; this persona can't reply or use its Slack tools until it is connected again. Messages sent to it are kept and delivered once it is.\n` +
      `Attach with ${attach} and answer it. Delivery waits until the prompt is answered. ${after} ${CONFLICT_NOTICE_HUMAN_ONLY_LINE}`
    )
  }
  return (
    `:warning: *Not connected* — this persona's session is running but is not connected to this server (${notice.cause}), and automatic restarts are disabled (\`session_restart_delay\` is 0), so nothing will reconnect it; this persona can't reply or use its Slack tools until it is connected again. Messages sent to it are kept and delivered once it is.\n` +
    `To recover: attach with ${attach}, deal with anything on screen and type ${reconnect}, or restart the server. ${CONFLICT_NOTICE_HUMAN_ONLY_LINE}`
  )
}

/** Spawn-failure remediation when agent-director raised `ErrSpawnNotFound`. */
export const SPAWN_NOT_FOUND_REMEDIATION = 'transient — restarting the server should resolve'

/** Spawn-failure remediation when CSCB's own restart cap (`ErrSpawnCapReached`) was reached. */
export const SPAWN_CAP_REACHED_REMEDIATION = 'restart the server to retry — automatic restarts are suspended for this persona'

/** Spawn-failure remediation for any other error. */
export const SPAWN_FAILURE_DEFAULT_REMEDIATION = 'Check server.log for details.'

/**
 * The remediation line of a spawn-failure notice (`notifySpawnFailure`),
 * decided by the error's class (`isAdErrorInstance`, `src/ad-error-class.ts`),
 * never by its name: `ErrSpawnNotFound`,
 * CSCB's own `ErrSpawnCapReached` (`notifyRestartCapReached`), and any other
 * error. A collision (`ErrInstanceIdCollision`) has no hint: it never reaches
 * the notice, and no post calls it a fault.
 */
function remediationHint(error: AgentDirectorError): string {
  if (isAdErrorInstance(error, ErrSpawnNotFound)) return SPAWN_NOT_FOUND_REMEDIATION
  if (isAdErrorInstance(error, ErrSpawnCapReached)) return SPAWN_CAP_REACHED_REMEDIATION
  return SPAWN_FAILURE_DEFAULT_REMEDIATION
}

// ---------------------------------------------------------------------------
// reconnectMcp — send `/mcp reconnect <server-name>` via library sendKeys
// ---------------------------------------------------------------------------

/**
 * The reconnect's outcome (`reconnectMcpWithCause`
 * reconnect row):
 *   - `ok`: `/mcp reconnect` was typed;
 *   - `dead-session`: the caller recovers the persona (the ladder through its
 *     find-missing run and resume/fresh-spawn, the restart adapter by
 *     sweeping and escalating it). Its cause (`DeadSessionCause`) says what
 *     agent-director answered. `waitForWaitingAndReconnect` also answers it
 *     for a row it read `ended` or `missing` (`row-read-finished`), or found
 * absent (`ErrSpawnNotFound`, `row-absent`), with no tmux probe. A `dead-session` from a row read or from a refusal as
 *     not interactive is not dead evidence and proves nothing about the
 * worker's process; the
 *     recovery's resume or spawn decides what holds the persona's name
 *     (agent-director classifies any leftover session, and a CONFLICT there
 * latches the persona);
 *   - `input-unconfirmed`: automatic input is held; the attempted call may
 *     have reached the agent (or its gateway explicitly refused submission).
 *     It is never a successful reconnect, death evidence or a counted failure.
 *     Only validated launch evidence or reviewed operator recovery releases it.
 *   - `transient`: nothing was typed by the refused call and nothing is concluded about the
 *     session: the persona latched at the reconnect (CONFLICT, UNUSABLE
 *     NAME) or was latched already, or agent-director could not act on the
 *     keystrokes (UNAVAILABLE, timeouts included, ENVIRONMENT, CONFIG,
 *     UNCLASSIFIED). It is never counted toward the restart cap, never a
 *     spawn-failure notice and never a `spawn-failed` entry: the ladder maps
 *     it to `latched` for a latched persona and otherwise to `retrying`
 * (uncounted), and the restart adapter to `transient`.
 */
export type ReconnectOutcome = 'ok' | 'dead-session' | 'transient' | 'input-unconfirmed' | 'profile-skipped'

/**
 * `waitForWaitingAndReconnect`'s outcome: a reconnect outcome (`ok`
 * only when `/mcp reconnect` was typed; `dead-session` as `ReconnectOutcome`
 * says, never for a `status` error other than `ErrSpawnNotFound`, and
 * always with its cause in the wait's result, `WaitDeadSession`;
 * `transient` for the wait's reconnect's own `transient`, for a refused
 * findMissing sweep, and for a server stop decided at the evidence read's
 * version re-check, never for a `status` error, nothing was
 * typed and nothing is counted); `not-reconnected`: the wait ended with the
 * persona's session alive, or its state unknown, but typed nothing (the row
 * moved to a live transient state, the timeout found it still live, or the
 * timeout `status` read failed), and has logged what happens next for the
 * restart delay in effect (`reportWaitEndedDisconnected`); or `cancelled`:
 * the persona's teardown cancelled the wait (`cancelWorkingRowWait`), and
 * nothing was typed; or `latched`: the persona is latched after one of the
 * wait's agent-director calls (an UNUSABLE NAME
 * answer or a `pending` row with no launch start at a `status` read, a
 * CONFLICT or UNUSABLE NAME at the evidence read's pane read, a note its
 * transcript `get` read, or a latch set elsewhere), the wait called nothing
 * more, typed nothing and raised no not-connected notice, and the ladder
 * answers `latched`.
 */
export type WaitReconnectOutcome = ReconnectOutcome | 'not-reconnected' | 'cancelled' | typeof WAIT_OUTCOME_LATCHED

/** The wait's outcome for a persona that is latched (`WaitReconnectOutcome`). */
export const WAIT_OUTCOME_LATCHED = 'latched'

/**
 * A `dead-session` end of the launch wait, with its cause. Each end has exactly one:
 *   - the wait's reconnect answered `dead-session`: the reconnect's cause,
 *     unchanged (`tmux-gone`, `row-not-interactive` or `row-absent`);
 *   - a `status` read, at the poll or the timeout, answered
 *     `ErrSpawnNotFound`: `row-absent`;
 *   - a `status` read, at the poll or the timeout (after its sweep), found
 *     the row `ended` or `missing`: `row-read-finished`, with that state
 *     (`finishedState`).
 * Of these only the reconnect's `tmux-gone` is dead evidence
 * (`isDeadEvidence`); the others are a refusal or row reads.
 */
export interface WaitDeadSession {
  readonly outcome: 'dead-session'
  readonly deadCause: DeadSessionCause
  /** With `row-read-finished` only: the state read, `ended` or `missing`. */
  readonly finishedState?: string
  /**
   * The newest Full Row the wait read beyond its caller's (its reconnect's,
   * its provenance read's, or a post-run `get` of its sweeps), by
   * `foldRowReading`: the newest reading of the row's Agent, labels and
   * session; absent when it read none newer.
   */
  readonly row?: GetResult
  /** With `row`: its `get`'s span in the order of compared row reads. */
  readonly rowSpan?: RowReadSpan
  /**
   * With a carried or held reading: the latest point at which a Full Row the
   * wait took in returned, when later than `rowSpan` (or the caller's
   * reading) shows (`HeldRowEvidence.returnedBy`): a reading taken in as
   * alike. No `get`'s span.
   */
  readonly readsReturnedBy?: number
  /**
   * None may decide, so no `row` is carried, the wait logs no line of its own
   * for this end, and the ladder answers its existing `deferred`: the Full
   * Rows the wait holds overlapped and differ (`HeldRowEvidence.unordered`),
   * or the row it would carry was read live and is not proven older than the
   * finished or absent state this end reads.
   */
  readonly rowsUnordered?: true
}

/** How the launch wait's body ends: a `dead-session` always carries its cause (`WaitDeadSession`). */
type WaitEnd = Exclude<WaitReconnectOutcome, 'dead-session'> | WaitDeadSession

/**
 * `waitForWaitingAndReconnectWithCause`'s answer: a `dead-session` with its
 * cause (`WaitDeadSession`), or any other outcome with, for `transient`,
 * whether the persona is latched, the server stops or this reconnect's retry
 * is disabled. `lastRead` is the row state the wait's last read gave, absent
 * when none answered.
 */
export type WaitReconnectResult =
  | (WaitDeadSession & { readonly lastRead?: LatchRowState })
  | {
      readonly outcome: Exclude<WaitReconnectOutcome, 'dead-session'>
      readonly latched?: true
      readonly stopping?: true
      readonly retryDisabled?: true
      readonly lastRead?: LatchRowState
    }

/** `DeadSessionCause`: the reconnect's `send-keys` answered GONE (`ErrTmuxSendKeys`). */
export const DEAD_SESSION_CAUSE_TMUX_GONE = 'tmux-gone'

/** `DeadSessionCause`: agent-director refused the keystrokes as not interactive (`ErrSpawnNotInteractive`). */
export const DEAD_SESSION_CAUSE_ROW_NOT_INTERACTIVE = 'row-not-interactive'

/** `DeadSessionCause`: no row has the persona's instance id (`ErrSpawnNotFound`), a row read. */
export const DEAD_SESSION_CAUSE_ROW_ABSENT = 'row-absent'

/**
 * `DeadSessionCause`: the launch wait's `status` read found the row `ended`
 * or `missing` (at its poll, or at its timeout after the sweep), a row read;
 * the wait's answer carries the state read (`WaitDeadSession`).
 */
export const DEAD_SESSION_CAUSE_ROW_READ_FINISHED = 'row-read-finished'

/**
 * `DeadSessionCause`: the collision ladder's one-line `read-pane` of a row
 * read `ask_user` or `check_permission` answered GONE (`ErrTmuxCaptureFailed`,
 * ladder action, `launchOnPromptRow`).
 */
export const DEAD_SESSION_CAUSE_PROMPT_ROW_LADDER_GONE = 'prompt-row-ladder-gone'

/**
 * Every `DeadSessionCause`, in one runtime list, so a test iterates the
 * values themselves.
 */
export const DEAD_SESSION_CAUSES = Object.freeze([
  DEAD_SESSION_CAUSE_TMUX_GONE,
  DEAD_SESSION_CAUSE_ROW_NOT_INTERACTIVE,
  DEAD_SESSION_CAUSE_ROW_ABSENT,
  DEAD_SESSION_CAUSE_ROW_READ_FINISHED,
  DEAD_SESSION_CAUSE_PROMPT_ROW_LADDER_GONE,
] as const)

/**
 * What proved a `dead-session` verdict. Only the GONE-based causes are dead evidence
 * (`isDeadEvidence`); a refusal or a row read never is:
 *   - GONE-based, dead evidence:
 *     - `tmux-gone`: the reconnect's `send-keys` answered GONE
 *       (`ErrTmuxSendKeys`): agent-director found no session of the row's
 *       launch. Answered at once, with no tmux server start and no second
 *       try;
 *     - `prompt-row-ladder-gone`: the collision ladder's `read-pane` of a
 *       prompt row answered GONE (`ErrTmuxCaptureFailed`, `launchOnPromptRow`,
 *);
 *   - a refusal, never dead evidence: `row-not-interactive`, agent-director
 *     refused the reconnect's keystrokes as not interactive
 * (`ErrSpawnNotInteractive`): the row finished (`ended` or
 *     `missing`) after the caller read it, or it reads `pending` and the
 * session holding the persona's name may be another launch's. A finished row is not proof that the worker is gone, so this
 *     is only a route into the restart path's decision, and the restart work
 * kills nothing because of it;
 *   - row reads, never dead evidence:
 *     - `row-absent`: no row has the persona's instance id
 *       (`ErrSpawnNotFound`), at the reconnect's `send-keys`, at the launch
 *       wait's `status` read or at the ladder's prompt-row `read-pane`;
 *     - `row-read-finished`: the launch wait read the row `ended` or
 *       `missing`.
 * The reconnect also answers `row-read-finished` when reconciliation after
 * a dialog hold finds a finished row (`ReconnectDeadSessionCause`).
 */
export type DeadSessionCause = (typeof DEAD_SESSION_CAUSES)[number]

/** The `DeadSessionCause`s `reconnectMcpWithCause` answers. */
export type ReconnectDeadSessionCause =
  | typeof DEAD_SESSION_CAUSE_TMUX_GONE
  | typeof DEAD_SESSION_CAUSE_ROW_NOT_INTERACTIVE
  | typeof DEAD_SESSION_CAUSE_ROW_ABSENT
  | typeof DEAD_SESSION_CAUSE_ROW_READ_FINISHED

/**
 * `reconnectMcpWithCause`'s answer: the outcome, with what goes with it. A
 * `dead-session` always carries its cause.
 */
export type ReconnectResult =
  | { outcome: 'profile-skipped' }
  | { outcome: 'input-unconfirmed'; facts: SubmissionUnconfirmedFacts }
  | { outcome: 'ok' }
  | {
      outcome: 'dead-session'
      /** What agent-director answered. */
      deadCause: ReconnectDeadSessionCause
      /** State read after reconciling a dialog-held disconnected launch. */
      finishedState?: string
      /**
       * The Full Row the reconnect's own `get` returned when it read the row
       * finished (its fresh get, or the get after a dialog-held sweep): the
       * newest reading of the row's Agent, labels and session, which the
       * resume decision compares in place of an older row. Absent when the
       * answer read no row.
       */
      row?: GetResult
      /** With `row`: its `get`'s span in the order of compared row reads. */
      rowSpan?: RowReadSpan
    }
  | {
      outcome: 'transient'
      /**
       * The persona is latched (the reconnect's CONFLICT or UNUSABLE NAME
       * answer latched it, or it was latched already and no `send-keys` was
       * made), so the ladder answers `latched` for it.
       */
      latched?: true
      /**
       * The keystrokes answered `ErrInvalidFlags` and the immediate version
       * re-check decided that the server stops; the
       * ladder answers a `failed` result marked `stopping`.
       */
      stopping?: true
      /** This covered reconnect owner was retired; do not arm its automatic retry. */
      retryDisabled?: true
    }

/**
 * Send `/mcp reconnect <MCP_SERVER_NAME>` to persona `key`'s row and answer
 * its outcome alone (`reconnectMcpWithCause`). `lastRead` is the row state
 * the caller last read, `waiting` when not given: every
 * reconnect is made only after a fresh row reads `waiting`.
 *
 * @param key  Persona key: addresses `cscb_<key>` and keys outage flags and notices.
 * @param lastRead  The row state the caller last read, for a latch the reconnect sets.
 * @param ref  Log reference; defaults to the key alone.
 */
export async function reconnectMcp(
  key: string,
  lastRead: LatchRowState = latchRowStateRead('waiting'),
  ref: string = keyRef(key),
): Promise<ReconnectOutcome> {
  return (await reconnectMcpWithCause(key, lastRead, ref)).outcome
}


function captureMcpReconnectOwnership(key: string): McpReconnectOwnership {
  const life = deliveryLifecycle
  return { life, request: life?.coveredReconnect(key), run: life?.coveredReconnectRun(key) }
}

export async function reconnectMcpWithCause(
  key: string,
  lastRead: LatchRowState,
  ref: string = keyRef(key),
  options: { isStartup?: boolean; ownership?: McpReconnectOwnership } = {},
): Promise<ReconnectResult> {
  // Select the whole capture, not its fields: undefined request/run/lifecycle
  // values are ownership facts too. A caller's earlier await cannot adopt work.
  const captured = options.ownership ?? captureMcpReconnectOwnership(key)
  const { life, request: routeRequest, run: pendingRun } = captured
  let ownedRun = pendingRun
  const ownsReconnect = () => ownsMcpReconnect(deliveryLifecycle, key, { life, request: routeRequest, run: ownedRun })
  const stale = (): ReconnectResult => ({ outcome: 'transient', retryDisabled: true })
  if (!ownsReconnect()) return stale()
  if (!personaEligibleNow(key)) return { outcome: 'transient' }
  if (stopExpiredCoveredReconnect(key)) return { outcome: 'transient', retryDisabled: true }
  prepareSubmissionInput(key)
  const skipProfile = (): ReconnectResult => {
    if (ownsReconnect()) retireProfileSkippedReconnect(life, key, routeRequest, ownedRun)
    return { outcome: 'profile-skipped' }
  }
  const getInput = () => life ? life.reconnectInput(key) : standaloneReconnectInputs.get(key)
  const clearInput = () => { if (life) life.clearReconnectInput(key); else standaloneReconnectInputs.delete(key) }
  const deferMcpReconnect = (): void => {
    if (!ownsReconnect()) return
    if (mayScheduleMcpReconnect(life, key, routeRequest, ownedRun) && !isLiveRowSequenceRunning(key)) life?.defer(key)
  }
  if (life?.deferred(key)) deferMcpReconnect()
  const defer = (): ReconnectResult => {
    if (!ownsReconnect()) return stale()
    if (!personaEligibleNow(key)) return { outcome: 'transient' }
    const held = heldInputAnswer(key)
    if (held) return held
    if (!mayScheduleMcpReconnect(life, key, routeRequest, ownedRun)) {
      const skipped = skipProfile()
      // These refusals have independent owners; skipping MCP must not stop
      // their retry controller or replace their existing outcome.
      if (personaLatchedNow(key) || isLiveRowSequenceRunning(key) || isOwnRowOldLifeHeld(key) || heldGateReadingOf(key) !== undefined || waitsOnKillFailedHold(key) || hasOpenKillFailureAlert(key)) return { outcome: 'transient' }
      return skipped
    }
    if (!isLiveRowSequenceRunning(key)) life?.defer(key)
    return { outcome: 'transient' }
  }
  if (personaLatchedNow(key)) {
    console.error(reconnectLatchedLine(ref))
    deferMcpReconnect()
    return { outcome: 'transient', latched: true }
  }
  if (hasOpenKillFailureAlert(key)) return defer()
  if (isOwnRowOldLifeHeld(key)) {
    recordOwnRowWaiting(key)
    console.error(reconnectHeldLine(ref, personaInstanceId(key), armOldLifeHoldTimer(key)))
    return defer()
  }
  // Unknown identity still gets the already-required fresh row read below.
  // A finished/absent reading keeps the ordinary death-evidence path.
  if (!lastReadIsFinished(lastRead) && runningAgentProfileOf(key)?.recoversOwnMcpSession === true) return skipProfile()
  if (life && (!life.active(key) || life.owner(key) !== 'free')) { deferMcpReconnect(); return { outcome: 'transient' } }
  // Recovery owns old in-flight text before even a launch's reconnect,
  // including while MCP is disconnected.
  if (life && !await life.recoverBeforeReconnect(key)) return defer()
  if (!ownsReconnect()) return stale()
  if (!personaEligibleNow(key)) return { outcome: 'transient' }
  if (personaLatchedNow(key)) { deferMcpReconnect(); return { outcome: 'transient', latched: true } }
  if (isOwnRowOldLifeHeld(key) || heldGateReadingOf(key) !== undefined || waitsOnKillFailedHold(key) || hasOpenKillFailureAlert(key)) return defer()
  // its span, which a later shared reading of the row is ordered against.
  const freshIssued = nextRowReadOrder()
  const read = await readPersonaOwnRow(key, { site: 'reconnect', what: 'fresh get' })
  const freshSpan: RowReadSpan = { issued: freshIssued, returned: nextRowReadOrder() }
  if (!ownsReconnect()) return stale()
  if (read.kind === OWN_ROW_READ_SKIPPED) return { outcome: 'transient' }
  if (read.kind === OWN_ROW_READ_ABSENT) { clearInput(); life?.clearDeferred(key); return { outcome: 'dead-session', deadCause: DEAD_SESSION_CAUSE_ROW_ABSENT } }
  if (read.kind !== OWN_ROW_READ_ROW || read.latched) return defer()
  if (hasOpenKillFailureAlert(key)) return defer()
  const row = read.row
  if ((routeRequest && (routeRequest.session !== row.session_id || !isCoveredRow(row))) ||
      (pendingRun && (pendingRun.session !== row.session_id || !isCoveredRow(row)))) {
    if (routeRequest) life?.finishCoveredReconnect(key, routeRequest)
    if (pendingRun) life?.finishCoveredReconnectRun(key, pendingRun)
    return { outcome: 'transient', retryDisabled: true }
  }
  busySendNoticeCoverage.set(key, isCoveredRow(row))
  const heldInput = heldInputAnswer(key)
  if (heldInput) return heldInput
  if (noteTagPromptReading(key, row) && !AGENT_DIRECTOR_DEAD_STATES.has(row.state)) {
    await inspectPersonaUpgrade(key)
    return defer()
  }
  if (AGENT_DIRECTOR_DEAD_STATES.has(row.state) && !routeRequest && !pendingRun) { clearInput(); life?.clearDeferred(key); return { outcome: 'dead-session', deadCause: DEAD_SESSION_CAUSE_ROW_NOT_INTERACTIVE, row, rowSpan: freshSpan } }
  const profile = agentProfileForRow(row.agent)
  if (!profile || profile.recoversOwnMcpSession) return skipProfile()
  let stored = submissionInputServices?.holds.get(key)
  // Before durable holds existed, a CSCB restart lost the in-memory reconnect
  // draft and ran the normal fresh-row path. Intents alone preserve that policy.
  if (stored?.kind === 'record' && ['text-intent', 'enter-intent'].includes(stored.record.step) && !getInput()) {
    if (!submissionInputServices!.holds.clear(key, stored.record.revision).ok) return holdSubmissionInput(key, unknownInputFacts())
    stored = submissionInputServices!.holds.get(key)
  }
  if (stored?.kind === 'record' && stored.record.step === 'text-ready') {
    const b = stored.record.binding
    if (b.instanceId !== row.instance_id || b.rowStartedAt !== row.started_at || b.sessionId !== row.session_id) return holdSubmissionInput(key, unknownInputFacts())
    const draft = { session: b.sessionId, launchStartedAt: row.launch_started_at }
    if (life) life.rememberReconnectInput(key, draft); else standaloneReconnectInputs.set(key, draft)
  }
  const priorInput = getInput()
  if (priorInput && (priorInput.session !== row.session_id || priorInput.launchStartedAt !== row.launch_started_at)) clearInput()
  if (life && !await life.recoverBeforeReconnect(key)) return defer()
  if (!ownsReconnect()) return stale()
  if (!personaEligibleNow(key)) return { outcome: 'transient' }
  if (hasOpenKillFailureAlert(key)) return defer()
  const currentProfile = runningAgentProfileOf(key)
  if (!currentProfile || currentProfile.recoversOwnMcpSession) return skipProfile()
  if (isCoveredRow(row)) {
    clearInput()
    const client = outageClientFor(key)
    const reconnectRun = life?.beginCoveredReconnect(key, row.session_id)
    ownedRun = reconnectRun
    let release = life?.acquire(key, 'reconnect'), coveredState = row.state, coveredRow = row
    if (life && !release) return defer()
    // This continuation acts on its exact latest Full Row. A failed Launch
    // clears the key-only cache but does not change that deciding row.
    const ready = () => ownsReconnect() && personaEligibleNow(key) && agentProfileForRow(coveredRow.agent)?.recoversOwnMcpSession === false && !personaLatchedNow(key) && !isOwnRowOldLifeHeld(key) && heldGateReadingOf(key) === undefined && !waitsOnKillFailedHold(key) && !hasOpenKillFailureAlert(key) && (!life || (life.active(key) && (life.owner(key) === 'reconnect' || (life.owner(key) === 'free' && AGENT_DIRECTOR_DEAD_STATES.has(coveredState)))))
    const finish = () => {
      if (life !== deliveryLifecycle || life?.coveredReconnectRun(key) !== reconnectRun) return
      if (routeRequest) life?.finishCoveredReconnect(key, routeRequest)
      if (reconnectRun) life?.finishCoveredReconnectRun(key, reconnectRun)
      else if (!life?.coveredReconnect(key) && !life?.coveredReconnectRun(key)) life?.clearDeferred(key)
    }
    // Retire only this run's continuation and request; a newer request survives.
    const retire = () => {
      const matchingRun = life === deliveryLifecycle && life?.coveredReconnectRun(key) === reconnectRun
      const requestBeforeFinish = life?.coveredReconnect(key)
      finish()
      // A launch-policy hold retires its matching run even if a newer route
      // request arrived. A retirement callback's new work keeps its deadline.
      if (matchingRun && life === deliveryLifecycle && !life?.coveredReconnectRun(key) &&
          (life?.coveredReconnect(key) === requestBeforeFinish || !life?.coveredReconnect(key))) life?.clearDeferred(key)
    }
    // A launch-policy handoff (a no-transcript reuse, or a replacement of a
    // row that differs from the Bot): its answer, read alike for both.
    const handOff = async (make: () => Promise<CoveredReuseHandoff | undefined>): Promise<ReconnectResult> => {
      if (!ownsReconnect()) return stale()
      if (isAtCap(key, RESTART_FAILURE_CAP)) {
        retire()
        return { outcome: 'transient', retryDisabled: true }
      }
      const profile = agentProfileForRow(coveredRow.agent)
      if (!profile || profile.recoversOwnMcpSession) return skipProfile()
      const handoff = await make()
      if (handoff) {
        const { reused, attempted } = handoff
        if (!isReuseSpawnCollided(reused) && LIVE_ROW_LAUNCH_SUCCESS_ACTIONS.has(reused.action)) {
          finish()
          return { outcome: 'ok' }
        }
        // Once the launch policy owns the answer, the covered timer must
        // not compete with its pending-only/full retry, hold or stop. A
        // newer request survives; only this run's deadline is retired.
        if (attempted || !ready() || isAtCap(key, RESTART_FAILURE_CAP) || currentAttemptLastError(key)?.armed === true || reused.action === 'latched' || reused.action === 'held' || (!isReuseSpawnCollided(reused) && reused.stopping)) {
          retire()
          return { outcome: 'transient', retryDisabled: true,
            ...(reused.action === 'latched' ? { latched: true } : {}),
            ...(!isReuseSpawnCollided(reused) && reused.stopping ? { stopping: true } : {}),
          }
        }
      }
      if (!ownsReconnect()) return stale()
      return defer()
    }
    // The Agent reading this run's resume was decided on; none when this run decided none.
    let resumedRowAgent: RowAgentKind | undefined
    const reuse = (error: AgentDirectorError): Promise<ReconnectResult> =>
      handOff(() => reuseCoveredWithoutTranscript(key, error, coveredState, ready, options.isStartup === true, resumedRowAgent))
    // The resume decision's replacement, made after the run has answered it.
    let replacement: Extract<CoveredResumeStep, { readonly kind: typeof COVERED_RESUME_REPLACEMENT }> | undefined
    let pauseRefusalObserved = false
    try {
      if (isNoTranscriptResumeError(reconnectRun?.resumeRefused)) return await reuse(reconnectRun.resumeRefused)
      const answer = await reconnectCovered({ key, row, client, continuation: reconnectRun, now: _now,
        onPauseRefused: cause => {
          if (!reconnectRun || !coveredReconnectRefusals || !ready()) return
          reconnectRun.retryDelayMs = coveredReconnectRefusals.noteRefused(key, reconnectRun, cause)
          pauseRefusalObserved = true
        },
        onPauseAccepted: () => {
          pauseRefusalObserved = false
          if (reconnectRun && ready()) coveredReconnectRefusals?.clear(key, reconnectRun, 'conditional pause completed')
        },
        definiteResumeFailure: isNoTranscriptResumeError,
        connection: () => getSessionByPersona(key),
        ready,
        readRow: async () => {
          const fresh = await readPersonaOwnRow(key, { site: 'reconnect', what: 'covered reconnect' })
          if (fresh.kind !== OWN_ROW_READ_ROW || fresh.latched) return undefined
          coveredState = fresh.row.state
          coveredRow = fresh.row
          return fresh.row
        },
        beforePause: fresh => {
          const persona = configuredPersonaForDelivery(key)
          return persona ? coveredPauseStepOf(persona, fresh) : 'deferred'
        },
        pause: () => withOutageDetection(key, undefined, 'pause', client => client.pause({ instance_id: personaInstanceId(key), only_if_waiting: true }), { client }),
        resume: async (finished): Promise<CoveredResumeDecision> => {
          const profile = agentProfileForRow(finished.agent)
          if (!profile || profile.recoversOwnMcpSession) return 'profile-skipped'
          // AD's observed end releases the old lease. Reacquire it before
          // resume and use the existing tracked launch/outage boundary.
          if (life?.owner(key) === 'free') release = life.acquire(key, 'reconnect')
          if (life && !release) throw new Error('Covered reconnect lost lifecycle ownership')
          const persona = configuredPersonaForDelivery(key)
          if (!persona) throw new Error('Covered reconnect persona is no longer applied')
          // Decide on exactly the finished row read after the pause, before any Launch.
          const step = coveredResumeStepOf(persona, finished, configuredDeliveryConfig())
          if (step.kind === COVERED_RESUME_REPLACEMENT) replacement = step
          if (step.kind !== COVERED_RESUME_RESUMED) return step.kind
          resumedRowAgent = step.rowAgent
          await launchCallWithWindow(persona, 'resume', client => client.resume({ instance_id: personaInstanceId(key) }), supportedRowAgentOf(finished.agent))
          return COVERED_RESUME_RESUMED
        },
        log: reason => console.error(`[slack] reconnect persona=${key}: ${reason}`),
        notify: () => { notifyPersonaNotConnected(key, { reason: 'auto-restart-disabled', cause: 'covered reconnect unavailable', covered: true }) },
      })
      if (!personaEligibleNow(key)) return { outcome: 'transient' }
      if (answer === 'profile-skipped') {
        return skipProfile()
      }
      if (answer === 'ok') {
        finish()
        return { outcome: 'ok' }
      }
      // The paused session is not reconnected: the launch policy replaces
      // its row under this run's ownership, and its answer is the handoff's.
      if (answer === COVERED_RESUME_REPLACEMENT && replacement !== undefined) {
        const { replacing, rowAgent } = replacement
        return await handOff(() => replaceCoveredRow(key, replacing, rowAgent, coveredState, ready, options.isStartup === true))
      }
      // Waiting Agent switches, unsupported clients and malformed calls never become automatic pause loops.
      if (answer === 'restart-required') {
        finish()
        return { outcome: 'transient', retryDisabled: true }
      }
      return defer()
    } catch (error) {
      if (!personaEligibleNow(key)) return { outcome: 'transient' }
      if (isNoTranscriptResumeError(error)) {
        if (reconnectRun) reconnectRun.resumeRefused = error
        return await reuse(error)
      }
      // Covered errors never count as death evidence. A subsequent row read
      // alone permits the caller's existing recovery policy to run.
      if (!pauseRefusalObserved) console.error(`[slack] covered reconnect persona=${key}: ${describeAdFailureForLog(error)}`)
      return defer()
    } finally { release?.() }
  }
  if (row.state !== 'waiting' || row.relay_mode !== 'on') return defer()
  const reading: DeliveryReading = { row: row.state, relay: true, marker: row.labels?.tag_prompt === '1', mcp: false, up: true, latched: personaLatchedNow(key), held: isOwnRowOldLifeHeld(key) || heldGateReadingOf(key) !== undefined || waitsOnKillFailedHold(key) || hasOpenKillFailureAlert(key), readable: true, receipts: [], relaunch: false, session: row.session_id, gate: life?.owner(key) ?? 'free', offset: 0, records: [] }
  const gateChoice = decideGate({ p: { accepted: [], fixed: [], sent: [], refused: [], delivered: [] }, e: createDeliveryPolicyState(), r: reading, g: { owner: life?.owner(key) ?? 'free', stage: 'none', deferred: true, due: true }, writer: { kind: 'none' }, compact: 'none' })
  if (gateChoice !== 'runReconnect') return defer()
  const release = life?.acquire(key, 'reconnect')
  if (life && !release) return defer()
  let input = getInput(), textCall = false
  const holds = submissionInputServices?.holds
  let holdRevision = stored?.kind === 'record' ? stored.record.revision : undefined
  const saveStep = (step: 'text-ready' | 'enter-intent' | 'uncertain', outcome?: SubmissionUnconfirmedFacts['kind']): boolean => {
    if (!holds || holdRevision === undefined) return !holds
    const inputHoldAdvance = holds.advance(key, holdRevision, step, outcome)
    if (inputHoldAdvance.ok) holdRevision = inputHoldAdvance.value.revision
    return inputHoldAdvance.ok
  }
  const clearRecord = (): boolean => !holds || (holdRevision !== undefined && holds.clear(key, holdRevision).ok)
  // The newest Full Row this reconnect read, with its span: a `dead-session`
  // answer to its keystrokes carries it, as the resume decision compares the
  // newest Full Row read of the row. No read is added.
  let newest: OrderedRowReading = { row, span: freshSpan }
  try {
    const textIssued = nextRowReadOrder()
    const textRow = await readPersonaOwnRow(key, { site: 'reconnect', what: 'before text' })
    const textSpan: RowReadSpan = { issued: textIssued, returned: nextRowReadOrder() }
    if (!ownsReconnect()) return stale()
    if (textRow.kind === OWN_ROW_READ_SKIPPED) return { outcome: 'transient' }
    if (textRow.kind === OWN_ROW_READ_ROW) {
      const profile = agentProfileForRow(textRow.row.agent)
      if (!profile || profile.recoversOwnMcpSession) return skipProfile()
    }
    if (textRow.kind !== OWN_ROW_READ_ROW || textRow.latched || textRow.row.labels?.tag_prompt !== '1' || textRow.row.relay_mode !== 'on' ||
        isCoveredRow(textRow.row) ||
        textRow.row.session_id !== row.session_id || textRow.row.launch_started_at !== row.launch_started_at ||
        textRow.row.state !== 'waiting' || personaLatchedNow(key) ||
        isOwnRowOldLifeHeld(key) || heldGateReadingOf(key) !== undefined || waitsOnKillFailedHold(key) || hasOpenKillFailureAlert(key) ||
        (life && (!life.active(key) || life.inputHeld(key) || life.owner(key) !== 'reconnect'))) return defer()
    newest = { row: textRow.row, span: textSpan }
    if (!input) {
      if (holds) {
        const saved = holds.begin(key, { instanceId: row.instance_id, rowStartedAt: row.started_at, sessionId: row.session_id, launchStartedAt: row.launch_started_at ?? null })
        if (!saved.ok) return holdSubmissionInput(key, unknownInputFacts())
        holdRevision = saved.value.revision
      }
      // Save intent before the call: an uncertain result may have left text
      // in AD's input. Every retry of this launch must finish with Enter.
      input = { session: row.session_id, launchStartedAt: row.launch_started_at }
      if (life) life.rememberReconnectInput(key, input)
      else standaloneReconnectInputs.set(key, input)
      console.error(reconnectStartLine(ref))
      textCall = true
      await withOutageDetection(key, undefined, 'send-keys', client => client.sendKeys({ instance_id: personaInstanceId(key), text: `/mcp reconnect ${MCP_SERVER_NAME}`, no_enter: true }))
      textCall = false
      if (!personaEligibleNow(key)) return { outcome: "transient" }
      if (!saveStep('text-ready')) return holdSubmissionInput(key, unknownInputFacts())
      if (!ownsReconnect()) return stale()
      if (life) await life.pause(ENTER_DELAY_MS)
      else await new Promise(resolve => setTimeout(resolve, ENTER_DELAY_MS))
    }
    if (!ownsReconnect()) return stale()
    if (life && (!life.active(key) || life.owner(key) !== 'reconnect')) return { outcome: 'transient' }
    if (personaLatchedNow(key) || isOwnRowOldLifeHeld(key) || hasOpenKillFailureAlert(key)) return defer()
    const enterIssued = nextRowReadOrder()
    const enterRow = await readPersonaOwnRow(key, { site: 'reconnect', what: 'before Enter' })
    const enterSpan: RowReadSpan = { issued: enterIssued, returned: nextRowReadOrder() }
    if (!ownsReconnect()) return stale()
    if (enterRow.kind === OWN_ROW_READ_SKIPPED) return { outcome: 'transient' }
    if (enterRow.kind === OWN_ROW_READ_ROW) {
      const profile = agentProfileForRow(enterRow.row.agent)
      if (!profile || profile.recoversOwnMcpSession) return skipProfile()
    }
    // the final read is awaited; a teardown, shutdown or
    // concurrent latch/hold during it must still prevent the control key.
    if (enterRow.kind !== OWN_ROW_READ_ROW || enterRow.latched || enterRow.row.labels?.tag_prompt !== '1' || enterRow.row.relay_mode !== 'on' ||
        isCoveredRow(enterRow.row) ||
        enterRow.row.session_id !== row.session_id || enterRow.row.launch_started_at !== row.launch_started_at ||
        enterRow.row.state !== 'waiting' || personaLatchedNow(key) ||
        isOwnRowOldLifeHeld(key) || heldGateReadingOf(key) !== undefined || waitsOnKillFailedHold(key) || hasOpenKillFailureAlert(key) ||
        (life && (!life.active(key) || life.inputHeld(key) || life.owner(key) !== 'reconnect' || getInput() !== input))) return defer()
    newest = { row: enterRow.row, span: enterSpan }
    if (!saveStep('enter-intent')) return holdSubmissionInput(key, unknownInputFacts())
    await withOutageDetection(key, undefined, 'send-keys', client => client.sendKeys({ instance_id: personaInstanceId(key), key: 'Enter' }))
    if (!personaEligibleNow(key)) return { outcome: "transient" }
    if (!clearRecord()) return holdSubmissionInput(key, unknownInputFacts())
    if (getInput() === input) clearInput()
    if (ownsReconnect()) life?.clearDeferred(key)
    return { outcome: 'ok' }
  } catch (err) {
    if (err instanceof PersonaEligibilityChanged || !personaEligibleNow(key)) return { outcome: 'transient' }
    const facts = submissionUnconfirmedFactsOf(err, textCall ? 'text' : 'enter')
    if (facts) {
      if (facts.kind !== 'not_started') {
        if (!saveStep('uncertain', facts.kind)) {
          submissionHolds.set(key, facts); life?.holdInput(key)
          return { outcome: 'input-unconfirmed', facts }
        }
        holdSubmissionInput(key, facts)
      }
      const fresh = await readPersonaOwnRow(key, { site: 'reconnect', what: 'submission outcome' })
      if (fresh.kind === OWN_ROW_READ_SKIPPED || !personaEligibleNow(key)) return { outcome: 'transient' }
      const submissionOutcomeLine = redactSlackLogText(buildAdInputOutcomeLine({ personaRef: ref, site: 'reconnect', facts, state: fresh.kind === OWN_ROW_READ_ROW ? fresh.row.state : undefined }))
      if (submissionInputServices) submissionInputServices.log(submissionOutcomeLine); else console.error(submissionOutcomeLine)
      if (facts.kind !== 'not_started') return { outcome: 'input-unconfirmed', facts }
      if (textCall) { if (!clearRecord()) return holdSubmissionInput(key, unknownInputFacts()); if (getInput() === input) clearInput() }
      else if (!saveStep('text-ready')) return holdSubmissionInput(key, unknownInputFacts())
      return defer()
    }
    if (textCall && deliveryTextWasRefused(err) && !clearRecord()) return holdSubmissionInput(key, unknownInputFacts())
    if (textCall && deliveryTextWasRefused(err) && getInput() === input) clearInput()
    if (!ownsReconnect()) return stale()
    const deliveryKeyFailureOutcome = await reconnectAnswerTo(key, lastRead, ref, err)
    if (!personaEligibleNow(key)) return { outcome: 'transient' }
    if (deliveryKeyFailureOutcome.outcome === 'dead-session') {
      if (getInput() === input) clearInput()
      if (ownsReconnect()) life?.clearDeferred(key)
      // an answer with no Full Row of its own carries this reconnect's newest one.
      if (deliveryKeyFailureOutcome.row === undefined) return { ...deliveryKeyFailureOutcome, row: newest.row, rowSpan: newest.span }
    } else deferMcpReconnect()
    return deliveryKeyFailureOutcome
  } finally { release?.() }
}

/**
 * `reconnectMcpWithCause`'s answer to a refused `send-keys` (`err`), by
 * class (reconnect row; see `reconnectMcpWithCause`
 * for the table). Logs its one line. Never throws.
 */
async function reconnectAnswerTo(key: string, lastRead: LatchRowState, ref: string, err: unknown): Promise<ReconnectResult> {
  if (err instanceof PersonaEligibilityChanged || !personaEligibleNow(key)) return { outcome: 'transient' }
  if (submissionUnconfirmedFactsOf(err, 'text')) return { outcome: 'input-unconfirmed', facts: submissionUnconfirmedFactsOf(err, 'text')! }
  if (isInvalidFlagsError(err)) return reconnectInvalidFlagsAnswer(key, ref, err)
  const { errorClass } = classifyAdError(err)
  // The reported name, as the launch sites' refusal lines give it.
  const failure = describeAdFailureForLog(err)
  if (errorClass === AD_ERROR_CLASS_GONE) {
    console.error(reconnectGoneLine(ref, failure))
    return { outcome: 'dead-session', deadCause: DEAD_SESSION_CAUSE_TMUX_GONE }
  }
  if (isAdErrorInstance(err, ErrSpawnNotInteractive)) {
    console.error(reconnectNotInteractiveLine(ref, failure))
    return { outcome: 'dead-session', deadCause: DEAD_SESSION_CAUSE_ROW_NOT_INTERACTIVE }
  }
  if (isAdErrorInstance(err, ErrSpawnNotFound)) {
    console.error(reconnectRowAbsentLine(ref, failure))
    return { outcome: 'dead-session', deadCause: DEAD_SESSION_CAUSE_ROW_ABSENT }
  }
  if (errorClass === AD_ERROR_CLASS_CONFLICT) {
    // The latch is set first; its line then carries what became of it. The
    // line's builder takes only the redacted description, the case and the
    // latch's own outcome text.
    logReconnectLine(
      reconnectConflictLine(
        ref,
        failure,
        recogniseConflictCase(conflictDescriptionOf(err)),
        latchOnConflict(key, err, REFUSED_OPERATION_NEXT_CHECK_OR_RECOVERY, lastRead),
      ),
    )
    return { outcome: 'transient', latched: true }
  }
  if (errorClass === AD_ERROR_CLASS_UNUSABLE_NAME) {
    logReconnectLine(reconnectUnusableNameLine(ref, failure, latchOnUnusableName(key, err, lastRead)))
    return { outcome: 'transient', latched: true }
  }
  console.error(reconnectTransientLine(ref, failure, errorClass))
  if (isAdErrorInstance(err, ErrDialogMaybeOpen)) {
    if (personaLatchedNow(key)) return { outcome: 'transient', latched: true }
    if (isOwnRowOldLifeHeld(key) || heldGateReadingOf(key) !== undefined || waitsOnKillFailedHold(key)) return { outcome: 'transient' }
    // AD checks permission holds before process liveness at send-keys.
    // Startup and subsequent reconnects must still reconcile a launch that
    // died without SessionEnd. This refusal itself is never death evidence.
    // Use the bounded shared sweep (including AD's pending grace), then let
    // AD's fresh row alone route the caller into its existing resume path.
    const sweep = await reconcileMissingSweep(key, 'reconnect dialog hold', ref, { nextStepGetKey: key })
    if (sweep === FIND_MISSING_LATCHED) return { outcome: 'transient', latched: true }
    if (sweep === FIND_MISSING_REFUSED) return { outcome: 'transient' }
    // this reconnect's own `get`, issued after the sweep, with its span.
    const issued = nextRowReadOrder()
    const read = await readPersonaOwnRow(key, { site: 'reconnect', what: 'get after dialog-held sweep', ref })
    const rowSpan: RowReadSpan = { issued, returned: nextRowReadOrder() }
    if (personaLatchedNow(key) || read.kind === OWN_ROW_READ_LATCHED || (read.kind === OWN_ROW_READ_ROW && read.latched)) {
      return { outcome: 'transient', latched: true }
    }
    if (read.kind === OWN_ROW_READ_ROW && AGENT_DIRECTOR_DEAD_STATES.has(read.row.state)) {
      return { outcome: 'dead-session', deadCause: DEAD_SESSION_CAUSE_ROW_READ_FINISHED, finishedState: read.row.state, row: read.row, rowSpan }
    }
    // A live/unverified or unreadable row remains held. No retry key,
    // Enter, pane read, kill, or launch is authorized by the refusal.
  }
  return { outcome: 'transient' }
}

/**
 * `reconnectMcpWithCause`'s answer to an `ErrInvalidFlags` (
 * `send-keys` gives it no meaning): exactly one immediate version re-check
 * (`classifyWithInvalidFlagsRecheck`; a stop it decides ends
 * the process as the re-check defines), then UNCLASSIFIED: `transient`,
 * carrying `stopping` when the re-check decided the stop, in
 * which case nothing is reported. Otherwise the answer takes
 * UNCLASSIFIED row through the outage state's site entry
 * (`reportUnclassifiedAtSite`), since the wrapper took the value as STATE.
 * One line (`reconnectInvalidFlagsLine`). Never throws.
 */
async function reconnectInvalidFlagsAnswer(key: string, ref: string, err: InvalidFlagsError): Promise<ReconnectResult> {
  const step = await classifyWithInvalidFlagsRecheck(err)
  const stopping = step.recheck.kind === RECHECK_OUTCOME_STOP
  if (!stopping) reportUnclassifiedAtSite(key, err, 'send-keys', step.classification)
  console.error(reconnectInvalidFlagsLine(ref, describeAdErrorClassification(step.classification), step.recheck.kind))
  return stopping ? { outcome: 'transient', stopping: true } : { outcome: 'transient' }
}


function logReconnectLine(line: string): void {
  console.error(line)
}

/** The reconnect's first line, before its one `send-keys` (`reconnectMcpWithCause`). */
export function reconnectStartLine(ref: string): string {
  return `[slack] reconnecting MCP server "${MCP_SERVER_NAME}": ${ref}`
}

/** The reconnect's line for a persona already latched: no `send-keys` is made. */
export function reconnectLatchedLine(ref: string): string {
  return `[slack] reconnectMcp: ${ref} is latched — no send-keys; transient, nothing typed`
}

/**
 * The reconnect's line for a persona whose own row is held for an old life
 * no `send-keys` is made; `armed` says whether its retry
 * timer was armed with the held-for-an-old-life cause, as the old-life hold
 * step's line does (`oldLifeHoldLaunchLine`): true, false (an arm was asked
 * for and failed) or `OLD_LIFE_HOLD_ARM_SKIPPED` (the arm was skipped on
 * purpose for a persona not applied, latched, held on `ErrInvalidFlags` or
 * not up, whose own line comes first; `OLD_LIFE_HOLD_SKIPPED_TIMER_PHRASE`):
 *
 * [slack] reconnectMcp: <ref> — its own row instanceId="<id>" is held for an old life that may still be running: no send-keys; transient, nothing typed; its retry timer is armed (held-for-old-life)
 * [slack] reconnectMcp: <ref> — its own row instanceId="<id>" is held for an old life that may still be running: no send-keys; transient, nothing typed; its retry timer could not be armed
 * [slack] reconnectMcp: <ref> — its own row instanceId="<id>" is held for an old life that may still be running: no send-keys; transient, nothing typed; its retry timer is not armed: the step skips this persona, as the line before says
 *
 * Pure.
 */
export function reconnectHeldLine(ref: string, instanceId: string, armed: boolean | typeof OLD_LIFE_HOLD_ARM_SKIPPED): string {
  const timer =
    armed === OLD_LIFE_HOLD_ARM_SKIPPED
      ? OLD_LIFE_HOLD_SKIPPED_TIMER_PHRASE
      : armed
        ? `its retry timer is armed (${UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD})`
        : 'its retry timer could not be armed'
  return (
    `[slack] reconnectMcp: ${ref} — its own row instanceId=${JSON.stringify(renderLogMessageText(instanceId))} is held for an old life ` +
    `that may still be running: no send-keys; transient, nothing typed; ${timer}`
  )
}

/**
 * The reconnect's line for a GONE answer (`ErrTmuxSendKeys`; `failure` is the
 * redacting describer's output): `dead-session` with cause `tmux-gone`, at
 * once, with no tmux server start and no second try.
 */
export function reconnectGoneLine(ref: string, failure: string): string {
  return `[slack] reconnectMcp: send-keys answered GONE for ${ref}: ${failure} — agent-director found no session of the row's launch; dead session (${DEAD_SESSION_CAUSE_TMUX_GONE}), with no tmux server start and no second try`
}

/**
 * The reconnect's line for `ErrSpawnNotInteractive` (`failure` is the
 * redacting describer's output): `dead-session` with cause
 * `row-not-interactive`, a route into the restart path's decision only. It
 * claims nothing about the worker's process.
 */
export function reconnectNotInteractiveLine(ref: string, failure: string): string {
  return `[slack] reconnectMcp: send-keys refused for ${ref}: ${failure} — agent-director refused the keystrokes as not interactive (the row finished after it was read, or a pending row's session may be another launch's), which does not prove the worker gone; dead session (${DEAD_SESSION_CAUSE_ROW_NOT_INTERACTIVE}), a route into the restart path's decision only`
}

/**
 * The reconnect's line for `ErrSpawnNotFound` (`failure` is the redacting
 * describer's output): `dead-session` with cause `row-absent`, a row read and
 * not a GONE.
 */
export function reconnectRowAbsentLine(ref: string, failure: string): string {
  return `[slack] reconnectMcp: send-keys found no row for ${ref}: ${failure} — no row has the persona's instance id (a row read, not a GONE); dead session (${DEAD_SESSION_CAUSE_ROW_ABSENT})`
}

/**
 * What `reconnectConflictLine` adds for the CONFLICT case "not this launch's
 * session": on a live row that is not `pending`, a leftover of an earlier
 * launch holds the persona's session.
 */
export const RECONNECT_NOT_THIS_LAUNCH_NOTE = "a leftover of an earlier launch may hold the persona's session"

/**
 * The reconnect's line for a CONFLICT answer (`failure` is the redacting
 * describer's output, `latchCase` the case its description's words give,
 * `outcome` what became of the latch): nothing was typed, the persona
 * latched, and the refused `send-keys` is never retried. The case "not this launch's session" also carries
 * `RECONNECT_NOT_THIS_LAUNCH_NOTE`.
 */
export function reconnectConflictLine(ref: string, failure: string, latchCase: ConflictLatchCase, outcome: string): string {
  const note = latchCase === LATCH_CASE_NOT_THIS_LAUNCH ? ` (${RECONNECT_NOT_THIS_LAUNCH_NOTE})` : ''
  return `[slack] reconnectMcp: send-keys refused for ${ref}: ${failure} — CONFLICT case=${latchCase}${note}: ${outcome}; nothing was typed and the send-keys is not retried; transient`
}

/**
 * The reconnect's line for an UNUSABLE NAME answer (`failure` is the
 * redacting describer's output, `outcome` what became of the latch): nothing
 * was typed and the persona latched.
 */
export function reconnectUnusableNameLine(ref: string, failure: string, outcome: string): string {
  return `[slack] reconnectMcp: send-keys refused for ${ref}: ${failure} — UNUSABLE NAME: ${outcome}; nothing was typed and the send-keys is not retried; transient`
}

/**
 * The reconnect's line for an `ErrInvalidFlags` answer after its one version
 * re-check (`classification` rendered by `describeAdErrorClassification`,
 * `recheck` the re-check's answer kind): UNCLASSIFIED, `transient`, nothing
 * typed.
 */
export function reconnectInvalidFlagsLine(ref: string, classification: string, recheck: string): string {
  return `[slack] reconnectMcp: send-keys for ${ref} answered ${classification} — UNCLASSIFIED after one immediate agent-director version re-check: ${recheck}; transient, nothing typed`
}

/**
 * The reconnect's line for every other refused `send-keys` (`failure` is the
 * redacting describer's output, `errorClass` its class): UNAVAILABLE,
 * ENVIRONMENT, CONFIG, UNCLASSIFIED, or a STATE, LAUNCH FAILURE or DIRECTORY
 * name gives no column. `transient`: nothing was typed, no
 * spawn-failure notice, nothing counted.
 */
export function reconnectTransientLine(ref: string, failure: string, errorClass: AdErrorClass): string {
  return `[slack] reconnectMcp: send-keys refused for ${ref}: ${failure} — ${errorClass}: transient; nothing was typed, no spawn-failure notice, nothing counted`
}

// ---------------------------------------------------------------------------
// waitForWaitingAndReconnect — used when a colliding spawn is in `working`
// ---------------------------------------------------------------------------

/** Hard cap on the wait-for-waiting poller (10 minutes). Test-only override below. */
export const WAIT_FOR_WAITING_TIMEOUT_MS = 10 * 60 * 1000

let _waitForWaitingTimeoutMs = WAIT_FOR_WAITING_TIMEOUT_MS

/** Test-only seam: override the wait-for-waiting timeout. */
export function _setWaitForWaitingTimeoutMs(ms: number): void {
  _waitForWaitingTimeoutMs = ms
}

/** Test-only seam: restore the default. */
export function _resetWaitForWaitingTimeoutMs(): void {
  _waitForWaitingTimeoutMs = WAIT_FOR_WAITING_TIMEOUT_MS
}


let _now: () => number = () => Date.now()

/** Test-only seam: override the clock of the `working`-row wait and evidence, of the findMissing memo and of each launch call's window (a suite passes `createFakeClock().now`). */
export function _setNow(now: () => number): void {
  _now = now
}

/** Test-only seam: restore the real clock. */
export function _resetNow(): void {
  _now = () => Date.now()
}

function conflictSetOutcomeText(outcome: ConflictLatchSetOutcome | undefined): string {
  return outcome === undefined ? 'nothing is latched (the answer is not CONFLICT)' : LATCH_SET_OUTCOME_TEXT[outcome]
}

function personaLatchedNow(key: string): boolean {
  return latchGateReadingOf(key) !== undefined
}

/**
 * Asked right after one of persona `key`'s own-row reads (`what` at `site`)
 * that did not itself latch it: true when the persona is
 * latched now (`personaLatchedNow`), latched elsewhere while the read was
 * awaited (the health tick reads even while a launch is in flight
 *), after logging one line; the caller then calls nothing more for
 * it. False otherwise, with nothing logged. Never throws.
 *
 * [slack] <site>: <ref> is latched after its <what> — nothing more is called for it
 */
function latchedAfterOwnRowRead(key: string, site: string, what: string, ref: string): boolean {
  if (!personaLatchedNow(key)) return false
  console.error(`[slack] ${site}: ${ref} is latched after its ${what} — nothing more is called for it`)
  return true
}

// ---------------------------------------------------------------------------
// Cancelling a launch's wait for a `working` row
// ---------------------------------------------------------------------------

/** A running `waitForWaitingAndReconnect`, which the persona's teardown can cancel. */
interface WorkingRowWait {
  cancelled: boolean
  /** Original MCP work, retained through the wait's reads and caller handoff. */
  reconnectOwnership: McpReconnectOwnership
  /** Ends the wait's current poll sleep at once (a no-op between sleeps). */
  wake: () => void
  /**
   * set when the wait answers 'transient' because its
   * reconnect latched the persona (a CONFLICT or UNUSABLE NAME answer to the
   * keystrokes) or found it latched, so the ladder answers `latched`.
   */
  latched?: true
  /**
   * set when the wait answers 'transient' because a version
   * re-check decided that the server stops (its evidence read's, or its
   * reconnect's after an `ErrInvalidFlags`); the ladder answers a `failed`
   * result marked `stopping`, records no `spawn-failed` entry and posts
   * nothing.
   */
  stopping?: true
  /** The reconnect retired its automatic retry owner; preserve that outcome through the wait. */
  retryDisabled?: true
  /**
   * the row state the wait's last `status` read gave (no row
   * for `ErrSpawnNotFound`), for a CONFLICT at the resume or spawn the ladder
   * makes after a `dead-session` verdict. Absent until a read answers.
   */
  lastRead?: LatchRowState
}

/** The running wait of each persona whose launch waits for a `working` row; at most one per persona, like its launch. */
const workingRowWaits = new Map<string, WorkingRowWait>()

/**
 * Personas whose launch in flight has not started its wait for a `working`
 * row yet, but whose teardown already cancelled it: a wait that launch
 * starts is cancelled from its first check. Forgotten when the launch settles
 * (`spawnForPersona`).
 */
const cancelledLaunchWaits = new Set<string>()

/**
 * cancel persona `key`'s launch wait for a `working` row
 * (`waitForWaitingAndReconnect`, up to `WAIT_FOR_WAITING_TIMEOUT_MS`). The
 * persona's teardown calls this, so it does not wait out a launch parked on
 * the row, and neither does the apply that runs it. A running
 * wait wakes from its poll sleep at once, checks the flag after each
 * agent-director call, types nothing and returns `cancelled`; its launch then
 * settles as `not-reconnected`. When a launch for the persona is in flight
 * but has not started its wait yet, a wait it starts later is cancelled from
 * its first check. Logs one line and returns true when it cancelled a
 * running or a coming wait; returns false, silently, when no launch for the
 * persona is in flight or its wait was already cancelled.
 */
export function cancelWorkingRowWait(key: string): boolean {
  const wait = workingRowWaits.get(key)
  if (wait !== undefined) {
    if (wait.cancelled) return false
    wait.cancelled = true
    wait.wake()
    console.error(`[slack] waitForWaitingAndReconnect: ${keyRef(key)} — cancelling its launch's wait for its working row`)
    return true
  }
  if (!inFlightLaunches.has(key) || cancelledLaunchWaits.has(key)) return false
  cancelledLaunchWaits.add(key)
  console.error(
    `[slack] waitForWaitingAndReconnect: ${keyRef(key)} — its launch in flight will not wait for a working row: any such wait is cancelled at once`,
  )
  return true
}

/** Sleep `ms` (the wait's poll interval), or until the wait is cancelled. */
function sleepUnlessCancelled(wait: WorkingRowWait, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      wait.wake = () => {}
      resolve()
    }
    wait.wake = done
  })
}

/** The wait's outcome once its teardown cancelled it: logged, nothing typed. */
function waitCancelled(ref: string): 'cancelled' {
  console.error(`[slack] waitForWaitingAndReconnect: the wait for ${ref} was cancelled (its persona is being torn down) — nothing typed`)
  return 'cancelled'
}

/** The wait's outcome once its persona is latched: logged, nothing more called, nothing typed. */
function waitLatched(ref: string): typeof WAIT_OUTCOME_LATCHED {
  console.error(
    `[slack] waitForWaitingAndReconnect: ${ref} is latched — the wait ends; nothing more is called and nothing is typed`,
  )
  return WAIT_OUTCOME_LATCHED
}

/**
 * Whether the wait must end now: its teardown cancelled it, or its persona
 * `key` is latched (`personaLatchedNow`). Asked after each
 * agent-director call the wait makes. Never throws.
 */
function waitMustEnd(key: string, wait: WorkingRowWait): boolean {
  if (!personaEligibleNow(key)) wait.cancelled = true
  return wait.cancelled || personaLatchedNow(key)
}

/** The ending outcome for a wait `waitMustEnd` answered true for: `cancelled` first, else `latched`. */
function endWait(ref: string, wait: WorkingRowWait): 'cancelled' | typeof WAIT_OUTCOME_LATCHED {
  return wait.cancelled ? waitCancelled(ref) : waitLatched(ref)
}

/** A wait's length for a notice: whole minutes from one minute up, else seconds. */
function describeWaitSpan(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`
}

/**
 * agent-director states in which the persona's session waits on a question
 * (`ask_user`) or a permission dialog (`check_permission`): nothing is ever
 * typed into them, and a persona left disconnected there is reported as
 * blocked on a prompt.
 */
export const PROMPT_ROW_STATES: ReadonlySet<string> = new Set(['ask_user', 'check_permission'])


function waitEndedNotice(state: string, cause: string): NotConnectedNotice {
  return PROMPT_ROW_STATES.has(state)
    ? { reason: 'blocked-on-prompt', autoRestartDisabled: true }
    : { reason: 'auto-restart-disabled', cause }
}

/**
 * How a launch wait that ends `not-reconnected` reports itself (
 * `reportWaitEndedDisconnected`): the head of its log line, the line's
 * follow-up with auto-restart on (the recovery the health check drives), and
 * the not-connected notice raised with `session_restart_delay` 0.
 */
export interface WaitEndedReport {
  readonly logHead: string
  readonly enabledFollowUp: string
  readonly notice: NotConnectedNotice
}

/**
 * The report of a wait whose poll read the row in `state`, a live state that
 * is neither `waiting` nor `working`: the notice is
 * `blocked-on-prompt` for a prompt state (`waitEndedNotice`).
 */
export function waitEndedOnStateReport(ref: string, state: string): WaitEndedReport {
  return {
    logHead: `[slack] waitForWaitingAndReconnect: ${ref} transitioned to state=${state} — aborting`,
    enabledFollowUp:
      'the health check reconnects it (tick sees alive && !connected on two ticks -> scheduleRestart -> reconnect; an ask_user or check_permission row is never typed into)',
    notice: waitEndedNotice(state, `it moved to state ${state} while CSCB waited to reconnect it`),
  }
}


export function waitTimedOutLiveReport(
  ref: string,
  timeoutMs: number,
  state: string,
): WaitEndedReport {
  return {
    logHead: `[slack] reconnect: gave up waiting for ${ref} after ${timeoutMs}ms — agent-director state=${state} (alive)`,
    enabledFollowUp: 'the health check schedules a reconnect after two disconnected ticks; AD row state and key refusals decide when it proceeds',
    notice: waitEndedNotice(state, `its agent-director row still read ${state} ${describeWaitSpan(timeoutMs)} after launch`),
  }
}

/**
 * The report of a wait whose timeout `status` read failed with any error but
 * `ErrSpawnNotFound`, `timeoutMs` after it started:
 * `described` is the error through the redacting describer and `errorClass`
 * its class. The line names no tmux session; the notice is
 * `auto-restart-disabled`, saying agent-director could not report the
 * persona's state.
 */
export function waitTimedOutUnreadReport(
  ref: string,
  timeoutMs: number,
  described: string,
  errorClass: AdErrorClass,
): WaitEndedReport {
  return {
    logHead: `[slack] waitForWaitingAndReconnect: timed out for ${ref} after ${timeoutMs}ms — its status read failed: ${described} (class=${errorClass}), so its state is not known — not reconnected`,
    enabledFollowUp:
      "the health check recovers it from its own reads of the row: once agent-director answers with the row live and the persona disconnected, the tick schedules a reconnect",
    notice: {
      reason: 'auto-restart-disabled',
      cause: `agent-director could not report its state when CSCB stopped waiting for it, ${describeWaitSpan(timeoutMs)} after launching it`,
    },
  }
}

/**
 * The one line a wait ending `not-reconnected` writes: `report`'s
 * head and, with `session_restart_delay` (`sessionRestartDelay`) on, its
 * follow-up; with it 0, that nothing will reconnect the persona and the
 * not-connected notice reports it.
 */
export function waitEndedDisconnectedLine(
  report: Pick<WaitEndedReport, 'logHead' | 'enabledFollowUp'>,
  sessionRestartDelay: number,
): string {
  return sessionRestartDelay !== 0
    ? `${report.logHead}; ${report.enabledFollowUp}`
    : `${report.logHead}; session_restart_delay is 0, so nothing will reconnect it — the not-connected notice reports it (once per episode)`
}

/**
 * The line of a wait whose `status` read found persona `ref`'s row absent
 * (`ErrSpawnNotFound`): at the poll, or, with `timedOutAfterMs`,
 * at the timeout read. The wait answers 'dead-session' with no tmux probe,
 * its cause `row-absent`, a row read and not dead evidence;
 * the recovery's spawn classifies any leftover session.
 */
export function waitRowAbsentLine(ref: string, timedOutAfterMs?: number): string {
  const at = timedOutAfterMs === undefined ? `${ref}'s` : `timed out for ${ref} after ${timedOutAfterMs}ms —`
  return `[slack] waitForWaitingAndReconnect: ${at} agent-director row is absent (ErrSpawnNotFound) — dead session (${describeDeadEvidence(carriedDeadEvidenceOf(DEAD_SESSION_CAUSE_ROW_ABSENT))}); the recovery's spawn classifies any leftover session`
}

/**
 * The line of a wait whose `status` read found persona `ref`'s row in
 * `state`, `ended` or `missing`: at the poll, or, with
 * `timedOutAfterMs`, at the timeout read after its sweep. The wait answers
 * 'dead-session' with no tmux probe, its cause `row-read-finished`, a row
 * read and not dead evidence: a finished row is not proof that the worker is
 * gone. The recovery's resume or spawn decides what holds the
 * persona's name.
 */
export function waitRowFinishedLine(ref: string, state: string, timedOutAfterMs?: number): string {
  const at = timedOutAfterMs === undefined ? `${ref}'s` : `timed out for ${ref} after ${timedOutAfterMs}ms — its`
  return `[slack] waitForWaitingAndReconnect: ${at} row reads state=${state} — dead session (${describeDeadEvidence(carriedDeadEvidenceOf(DEAD_SESSION_CAUSE_ROW_READ_FINISHED))}); the recovery's resume or spawn decides what holds its name`
}

/**
 * The line of a wait whose poll `status` read failed with any error but
 * `ErrSpawnNotFound`: `described` is the error through the
 * redacting describer and `errorClass` its class. The wait goes on; it writes
 * this for its first failed read and again only when the class changes.
 */
export function waitPollStatusErrorLine(ref: string, described: string, errorClass: AdErrorClass): string {
  return `[slack] waitForWaitingAndReconnect: status read failed for ${ref}: ${described} (class=${errorClass}) — its state is not known; still waiting for its working row, nothing posted`
}

/**
 * the wait ends with the persona's session alive but not reconnected.
 * Log what happens next for the restart delay in effect
 * (`waitEndedDisconnectedLine`): with auto-restart on, the recovery the health
 * check drives; with `session_restart_delay` 0, that nothing will reconnect
 * it, and raise the once-per-episode not-connected notice, so the persona is
 * never left down silently. Returns the wait's outcome, `not-reconnected`.
 */
function reportWaitEndedDisconnected(key: string, config: PersonaConfig, report: WaitEndedReport): 'not-reconnected' | 'profile-skipped' {
  const profile = runningAgentProfileOf(key)
  if (!profile || profile.recoversOwnMcpSession) return 'profile-skipped'
  console.error(waitEndedDisconnectedLine(report, config.session_restart_delay))
  if (config.session_restart_delay === 0) notifyPersonaNotConnected(key, report.notice)
  return 'not-reconnected'
}

// ---------------------------------------------------------------------------
// reconcileMissingSweep — shared, load-shedding findMissing sweep
// ---------------------------------------------------------------------------

/**
 * The findMissing memo window, measured on the session manager's
 * clock (`_now`). AD's `findMissing({})` is a whole-store, per-row
 * evidence-based sweep, so two sweeps fired within a few seconds of each
 * other return the same verdicts. On a fleet restart, startupSessionManager
 * (concurrency=3) resolves collisions across N channels near-simultaneously,
 * and every `working`-row collision — plus each dead-path
 * `reconcileMissingFirst` — would otherwise fire its own whole-store sweep
 * (N sweeps, up to 3 concurrent). Single-flight collapses concurrent ordinary
 * callers onto one in-flight run; the window then lets ordinary callers
 * arriving just after it resolves reuse that result instead of re-sweeping.
 *
 * 10s comfortably covers one startup reconcile wave (the whole concurrency=3
 * wave over the fleet completes well inside this window) and collapses a
 * same-tick escalate-dead burst: when N personas escalate together (
 * fleet shape — /tmp wiped, every persona dead-tmux at once), those
 * `sweepDeadTmuxChannel` callers land inside the window and share the single
 * in-flight or memoized sweep — one findMissing reconciles the whole store for
 * all of them. Across ticks the window is far shorter than the ~120s
 * health-check cadence, so a later tick's escalate-dead sweep falls outside
 * it and runs again. A swept row is not sure to read dead afterwards:
 * agent-director may leave it live (in `unverified_ids`, or, when `pending`,
 * not judged at all), and it may stay live for further ticks; each
 * escalate-dead tick then sweeps again, with no step beyond the sweep, and
 * the restart path posts the slow-recovery notice once after 3 such ticks
 * Only redundant load is shed (see the
 * `_buildReconnectSessionAdapter` call-site note in src/server.ts and
 * docs/architecture.md's sweep note).
 *
 * A bypassing run (`FIND_MISSING_RUN_BYPASSING`) ignores the
 * window and anything in flight; its result is memoized for later ordinary
 * callers like any other run's.
 */
export const FIND_MISSING_MEMO_TTL_MS = 10 * 1000

/**
 * An ordinary findMissing run: a caller arriving inside the
 * memo window reuses the memoized result, and one arriving while a run is in
 * flight joins it. Every caller today is ordinary.
 */
const FIND_MISSING_RUN_ORDINARY = 'ordinary'

/**
 * A bypassing findMissing run: a new call whatever is
 * memoized or in flight, whose result is memoized for later ordinary callers
 * (`bypassingFindMissingSweep`).
 */
const FIND_MISSING_RUN_BYPASSING = 'bypassing'

/** The kind of a findMissing run. */
type FindMissingRunKind = typeof FIND_MISSING_RUN_ORDINARY | typeof FIND_MISSING_RUN_BYPASSING

/** What a findMissing run is asked for (`reconcileMissingSweep`, `sharedFindMissingSweep`). */
interface FindMissingSweepOptions {
  /** The run kind; ordinary when absent. */
  readonly kind?: FindMissingRunKind
  /**
   * The persona whose own row the caller's next step reads with a `get`: a run
   * this caller starts makes no post-run `get` of that row.
   * Only the starter's key counts: an ordinary caller that joins the run gets
   * no read of that row from it.
   */
  readonly nextStepGetKey?: string
  /**
   * The start sweep's run (`runStartSweepPostKillFindMissing`, which acts
   * for no persona): a run this caller starts makes its post-run `get`s with
   * an UNUSABLE NAME answer routed, so it latches nothing and is carried as a failed read. The note and launch-start
   * decisions still latch there. A run another
   * caller started keeps that caller's reads.
   */
  readonly startSweepRun?: boolean
  /**
   * Asked once when a run this caller starts has returned, before its
   * post-run `get`s: an answer other than true (or a throw) makes none, with
   * one line (the start sweep's shutdown stop). Asked again
   * as each of those `get`s settles, before its answer is acted on: an
   * answer other than true leaves that `get`'s answer not acted on
   * (`readListedPersonaRows`). Absent: the `get`s are made and acted on.
   */
  readonly postRunGetsGo?: () => boolean
  readonly protectedIds?: ReadonlySet<string>
  /** Only this authorized old-life target may end its hold despite service refusal. */
  readonly oldLifeInstanceId?: string
  /**
   * Told what the post-run `get` of the caller's own row read (its state, or
   * no row for `ErrSpawnNotFound`), once the run this caller started or
   * joined has resolved, when that `get` was made and acted on and did not
   * latch the persona (a read of the row after the
   * path's own find-missing run). Never told on a memo hit, a failed run, a
   * refused `get` or a row not listed in `unverified_ids`. A sink that throws
   * is ignored. Absent: nothing is told. The observation carries that
   * `get`'s span, and its Full Row when it read one; the run may have been
   * started, and its `get` issued, before the caller joined it, so a caller
   * orders it against what it holds before acting on it.
   */
  readonly onOwnRowRead?: (observation: OwnRowObservation) => void
}

/**
 * What one post-run `get` of a caller's own row read
 * (`FindMissingSweepOptions.onOwnRowRead`): its state, or no row, with the
 * `get`'s span in the order of compared row reads, and its Full Row with
 * that span when it read a row.
 */
export interface OwnRowObservation {
  readonly read: LatchRowState
  readonly span: RowReadSpan
  readonly reading?: OrderedRowReading
}

/** The context an UNUSABLE NAME answer to the start sweep's post-run `get`s is routed in. */
const START_SWEEP_ROUTED_CONTEXT = 'the start sweep'

let _findMissingMemoTtlMs = FIND_MISSING_MEMO_TTL_MS

/** What the post-run `get`s of a run read (`readListedPersonaRows`). */
interface PostRunReads {
  /**
   * The configured personas whose own row a post-run `get` of this run read
   * as latching (`OwnRowRead.latched`) or that answered
   * UNUSABLE NAME (`OWN_ROW_READ_LATCHED`).
   */
  readonly latchedKeys: ReadonlySet<string>
  /**
   * The configured personas whose own row's post-run `get` failed with an
   * error other than `ErrSpawnNotFound` and UNUSABLE NAME (`OWN_ROW_READ_REFUSED`), each with
   * that error, carried unchanged; in the start sweep's run an UNUSABLE NAME
   * answer too, which latched nothing there. Only
   * the persona's own caller acts on it (`postRunGetRefusal`
   *), and an UNUSABLE NAME answer is no refusal there.
   */
  readonly refusedReads: ReadonlyMap<string, unknown>
  /**
   * The configured personas whose own row's post-run `get` was acted on and
   * did not latch, each with what it read: the row's state
   * (`latchRowStateRead`) or no row for `ErrSpawnNotFound`. Only the
   * persona's own caller is told it (`FindMissingSweepOptions.onOwnRowRead`).
   */
  readonly readStates: ReadonlyMap<string, LatchRowState>
  /** Each such `get`'s span in the order of compared row reads, for a row or no row alike. */
  readonly readSpans: ReadonlyMap<string, RowReadSpan>
  /**
   * The Full Row each such `get` returned, for a row it read (never for no
   * row), with that `get`'s span in the order of compared row reads: its
   * whole reading, Agent, labels and session with its state. A caller that
   * joined the run may hold a reading newer than it, so it orders the two
   * (`orderRowReadings`) before letting it replace its own. Only the
   * persona's own caller is told it (`onOwnRowRead`).
   */
  readonly readRows: ReadonlyMap<string, OrderedRowReading>
}

/** What a run that resolved hands every caller awaiting it: its result and its post-run reads. */
interface FindMissingRunOutcome extends PostRunReads {
  readonly result: FindMissingResult
}

/** One findMissing run the server made. `seq` orders runs by when they started. */
interface FindMissingRun {
  readonly seq: number
  readonly kind: FindMissingRunKind
  readonly promise: Promise<FindMissingRunOutcome>
}

/** Sequence number of the most recently started run (`FindMissingRun.seq`). */
let _findMissingRunSeq = 0
/**
 * The most recently started run while it is in flight: ordinary callers join
 * it. Cleared when that run settles; an older run settling never clears it.
 */
let _findMissingInFlight: FindMissingRun | null = null
/**
 * The memo: the result of the most recently started run that succeeded, with
 * the time its call resolved (`_now`) and its `seq`. A run that started earlier
 * than the memoized one never overwrites it; a failure never touches it.
 */
let _findMissingLast: { result: FindMissingResult; at: number; seq: number } | null = null

/**
 * Test-only seam (mirrors `_setWaitForWaitingTimeoutMs`): override the memo
 * window (`FIND_MISSING_MEMO_TTL_MS` by default).
 */
export function _setFindMissingMemoTtlMs(ms: number): void {
  _findMissingMemoTtlMs = ms
}

/**
 * Test-only seam: clear all memo state (the in-flight run, the memoized
 * result, the run sequence) and restore the default window. Tests that count
 * findMissing calls must call this in their setup/teardown to stay
 * deterministic.
 */
export function _resetFindMissingMemo(): void {
  _findMissingInFlight = null
  _findMissingLast = null
  _findMissingRunSeq = 0
  _findMissingMemoTtlMs = FIND_MISSING_MEMO_TTL_MS
}

/**
 * Run AD's per-row, evidence-based `findMissing({})` sweep for persona `key`
 * through `withOutageDetection`, shedding redundant load (
 * `sharedFindMissingSweep` holds the rules):
 *
 * - An ordinary run (the default) reuses a result memoized inside the window
 *   and joins a run in flight; a bypassing run always makes a new call.
 * - After a run the server makes (not a memo reuse), each configured
 *   persona's own row listed in `unverified_ids` is read with one `get`
 *   (except `opts.nextStepGetKey`'s and an already-latched persona's), and
 *   only a `provenance_conflict` note there latches.
 *
 * Failures are never memoized. A failure the arming predicate answers a cause
 * for (`refusalAt` with verb `find-missing`, which is not a
 * read verb, so an UNAVAILABLE, an ENVIRONMENT, a CONFIG or an UNCLASSIFIED
 * answer) is a refusal: one refusal line, and
 * `FIND_MISSING_REFUSED`, after which the caller calls nothing more in its
 * attempt. Any other failure, UNUSABLE NAME included, logs once and lets the
 * caller proceed. A post-run `get` of persona `key`'s own row that fails with
 * an error other than `ErrSpawnNotFound` is handled as a `get` at an
 * site (`refusalAt` with verb `get`): a refusal
 * answers `FIND_MISSING_REFUSED` too; an UNUSABLE NAME answer there latches
 * the persona, whose caller then gets `FIND_MISSING_LATCHED`.
 *
 * @param key persona key: the outage key and log context — the sweep itself is whole-store.
 * @param logPrefix distinguishes the call sites in the log line.
 * @param ref log reference; defaults to the key alone.
 * @param opts the run kind and the next-step `get` key; an ordinary run with none by default.
 * @returns the sweep's result (this caller's run, a shared in-flight one or
 *   the memoized one), `FIND_MISSING_REFUSED` for a refusal,
 *   `FIND_MISSING_LATCHED` when persona `key` is latched once the sweep is
 * done, or undefined when the sweep failed otherwise.
 */
async function reconcileMissingSweep(
  key: string,
  logPrefix: string,
  ref: string = keyRef(key),
  opts: FindMissingSweepOptions = {},
  call: FindMissingCallOptions = {},
): Promise<FindMissingSweepAnswer> {
  return sharedFindMissingSweep(
    async () => {
      try {
        return await withOutageDetection(key, undefined, 'find-missing', (client) => client.findMissing({}), call.outage)
      } catch (err) {
        noteFindMissingFailure(call, err)
        throw err
      }
    },
    logPrefix,
    ref,
    key,
    opts,
  )
}

/** AD owns provisional transcript discovery. Share the existing sweep and
 * its refusal/latch handling; the delivery engine reads its own row next. */
export async function refreshDeliveryTranscript(key: string): Promise<boolean> {
  const read = beginRunningAgentRead(key)
  const canRead = () => read.current() && runningAgentProfileOf(key)?.deliveryTranscript.canRefresh === true &&
    (!deliveryLifecycle || deliveryLifecycle.active(key)) && !personaLatchedNow(key)
  try {
    if (!canRead()) return false
    const answer = await reconcileMissingSweep(key, 'delivery-transcript', keyRef(key), {
      nextStepGetKey: key, postRunGetsGo: canRead,
    })
    return typeof answer === 'object' && answer !== null && canRead()
  } finally { read.finish() }
}

/**
 * How a persona's own findMissing call is made (`bypassingFindMissingSweep`):
 * its wrapper's options (an old-life wait's calls arm nothing for the old
 * key) and a sink told the call's failure before it
 * is handled (the wait's record of what its calls met). Absent: the wrapper's
 * defaults, no sink.
 */
export interface FindMissingCallOptions {
  /** Exact old-life target; used only for hold-end evidence with outage.oldLife. */
  readonly oldLifeInstanceId?: string
  readonly outage?: OutageDetectionOptions
  readonly onFailure?: (err: unknown) => void
}

/** Tell `call.onFailure` the run's failure; a throw is ignored. */
function noteFindMissingFailure(call: FindMissingCallOptions, err: unknown): void {
  try {
    call.onFailure?.(err)
  } catch {
    /* the sink's own failure changes nothing about the run */
  }
}

/**
 * What a persona's findMissing sweep answers (`reconcileMissingSweep`,
 * `bypassingFindMissingSweep`): the result, `FIND_MISSING_REFUSED`,
 * `FIND_MISSING_LATCHED`, or undefined for any other failure.
 */
export type FindMissingSweepAnswer =
  | FindMissingResult
  | typeof FIND_MISSING_REFUSED
  | typeof FIND_MISSING_LATCHED
  | undefined

/**
 * A persona's findMissing sweep that was refused: the sweep
 * failed with an error the arming predicate answers a cause for, which for
 * `find-missing` (not a read verb) is an UNAVAILABLE, an ENVIRONMENT, a
 * CONFIG or an UNCLASSIFIED answer; or the sweep succeeded
 * and the post-run `get` of the persona's own row failed with such an error,
 * which for `get` is any error but `ErrSpawnNotFound` and an UNUSABLE NAME
 * answer. The caller stops its launch or recovery attempt:
 * no resume, kill, delete, launch, reconnect or dead-session verdict follows.
 */
export const FIND_MISSING_REFUSED: unique symbol = Symbol('find-missing refused')

/**
 * A persona's findMissing sweep after which the persona is latched: a post-run `get` of its own row read the latching note or answered UNUSABLE NAME, or the
 * installed latch answers it latched
 * (`personaLatchedNow`). The caller makes no further agent-director call for
 * the persona: no status read, resume, kill, delete, launch or reconnect.
 */
export const FIND_MISSING_LATCHED: unique symbol = Symbol('find-missing latched')

/**
 * The memo and single-flight core of every findMissing caller
 * `start` makes the call when a run starts: a
 * persona's call through `withOutageDetection`, or the start sweep's direct
 * call (`runStartSweepPostKillFindMissing`), which acts for no persona. Never
 * throws.
 *
 * Run kinds (`opts.kind`):
 * - ordinary (the default): the run in flight, if any, is joined (a
 *   bypassing one included); otherwise a result memoized less than the
 *   window ago (`_findMissingMemoTtlMs`, on `_now`) is returned with no call
 *   and no `get`; otherwise a run starts;
 * - bypassing: a run always starts, and becomes the run in flight that later
 *   ordinary callers join.
 * A run that succeeds is memoized only when no run started after it has been
 * memoized already, so an older run resolving later never overwrites a newer
 * result, and it clears the in-flight slot only while it is still the run
 * there. Each run logs its line once (the starter's `logPrefix` and `ref`):
 *
 *   [slack] <logPrefix>: findMissing sweep for <ref> — count=<n> ids=[…] unverified=<n> unverified_ids=[…]
 *   [slack] <logPrefix>: bypassing findMissing sweep for <ref> — count=<n> ids=[…] unverified=<n> unverified_ids=[…]
 *
 * Post-run `get`s (`readListedPersonaRows`): when a run
 * resolves, and before any caller awaiting it (its starter and its joiners
 * alike) goes on, each configured persona's own row listed in
 * `unverified_ids` is read with one `get` through the shared own-row read
 * (`readPersonaOwnRow`), except the row of the starter's
 * `opts.nextStepGetKey` and the row of a persona already latched then
 * (`personaLatchedNow`), which is skipped with no `get` and no latch call.
 * A memo hit makes no `get`. When the `get` of a
 * persona caller's own row failed with an error other than
 * `ErrSpawnNotFound`, that caller, the starter or a joiner, handles it as a
 * `get` at an site (`postRunGetRefusal`): a
 * joiner first reports it under its own key, then a refusal (`refusalAt`
 * with `get`) logs its line and answers `FIND_MISSING_REFUSED`:
 *
 * [slack] <logPrefix>: post-sweep get refused for <ref>: <failure> — no spawn-failure notice; nothing more is called
 *
 * An UNUSABLE NAME answer there is no failed read: it latched the persona
 * so its caller gets `FIND_MISSING_LATCHED`. A
 * failed `get` of another persona's row only shows in the run's line, and
 * no failed `get` changes the run's result or its memo.
 *
 * Failures, of either kind, are logged with the run kind, never memoized, and
 * leave any earlier memoized result in place; a failed run makes no `get`.
 * A joiner's failure is its own: a failed sweep is reported to the retry
 * timer once per persona that met it: the starter's
 * `withOutageDetection` reports it under the starter's key, and a persona
 * that joined a run someone else started (another persona's, or the start
 * sweep's direct call) reports it here under its own key. A joiner whose
 * sweep failed with ENVIRONMENT (`ErrTmuxNotAvailable`, by class through
 * `src/ad-error-class.ts`) also raises its own 'tmux-unavailable' before that
 * report, as the starter's wrapper does for the starter: same
 * onset, same-flag dedupe. A joiner whose sweep failed with CONFIG
 * (`ErrConfigMalformed`) raises its own 'ad-config-malformed' the same way
 * For a persona's caller, the starter and each joiner alike,
 * a refused sweep answers `FIND_MISSING_REFUSED`; a caller
 * that acts for no persona only ever gets undefined for a failure. Any other
 * failure logs:
 *
 *   [slack] <logPrefix>: findMissing sweep failed for <ref>: <failure> — proceeding
 *   [slack] <logPrefix>: bypassing findMissing sweep failed for <ref>: <failure> — proceeding
 *
 * A persona's caller gets `FIND_MISSING_LATCHED` instead of a result or
 * undefined when its persona is latched once the sweep is done: a post-run `get` of this run read its row as latching, or
 * `personaLatchedNow` answers true. The caller logs its own stop line. A
 * refusal, of the sweep or of the post-run `get` of the caller's own row,
 * answers `FIND_MISSING_REFUSED` whether or not the persona is latched.
 */
async function sharedFindMissingSweep(
  start: () => Promise<FindMissingResult>,
  logPrefix: string,
  ref: string,
  key?: undefined,
  opts?: FindMissingSweepOptions,
): Promise<FindMissingResult | undefined>
async function sharedFindMissingSweep(
  start: () => Promise<FindMissingResult>,
  logPrefix: string,
  ref: string,
  key: string,
  opts?: FindMissingSweepOptions,
): Promise<FindMissingSweepAnswer>
async function sharedFindMissingSweep(
  start: () => Promise<FindMissingResult>,
  logPrefix: string,
  ref: string,
  key?: string,
  opts: FindMissingSweepOptions = {},
): Promise<FindMissingSweepAnswer> {
  const kind = opts.kind ?? FIND_MISSING_RUN_ORDINARY

  // Single flight (ordinary runs only): join the run in flight rather than
  // starting one. Asked before the memo, so an ordinary caller arriving while
  // a bypassing run is in flight joins it; with ordinary runs alone a run is
  // in flight only once the memo has expired.
  const joined = kind === FIND_MISSING_RUN_ORDINARY ? _findMissingInFlight : null

  // Memo hit (ordinary runs only): a recent successful run is still inside the window.
  if (
    joined === null &&
    kind === FIND_MISSING_RUN_ORDINARY &&
    _findMissingLast &&
    _now() - _findMissingLast.at < _findMissingMemoTtlMs
  ) {
    return latchedOr(key, _findMissingLast.result, NO_LATCHED_KEYS)
  }

  const run = joined ?? startFindMissingRun(start, kind, opts, logPrefix, ref)
  if (joined === null) _findMissingInFlight = run

  let outcome: FindMissingRunOutcome
  try {
    outcome = await run.promise
  } catch (err) {
    // A joiner's failure is its own: raise and report it under its key, as the
    // starter's wrapper did under the starter's.
    if (joined !== null && key !== undefined) {
      const { errorClass } = classifyAdError(err)
      if (errorClass === AD_ERROR_CLASS_ENVIRONMENT) {
        // the raising error picks the onset. A `find-missing`
        // run raises it for a latched persona too.
        raiseTmuxUnavailable(key, err, 'find-missing')
      } else if (errorClass === AD_ERROR_CLASS_CONFIG) {
        // one outage per persona that met the answer.
        raiseAdConfigMalformed(key, err)
      }
      reportAgentDirectorError(key, err, 'find-missing')
    }
    const what = findMissingSweepWords(run.kind)
    // a refused sweep stops the persona's attempt.
    if (key !== undefined && refusalAt(key, err, 'find-missing', logPrefix, what, ref)) {
      return FIND_MISSING_REFUSED
    }
    const e = err instanceof AgentDirectorError ? err : new AgentDirectorError('findMissing', 'UnknownError', String(err))
    console.error(`[slack] ${logPrefix}: ${what} failed for ${ref}: ${describeAgentDirectorFailure(e)} — proceeding`)
    return latchedOr(key, undefined, NO_LATCHED_KEYS)
  }
  // a failed post-run `get` of the caller's own row stops its attempt.
  if (key !== undefined && postRunGetRefusal(key, outcome.refusedReads, joined !== null, logPrefix, ref)) {
    return FIND_MISSING_REFUSED
  }
  if (key !== undefined) tellOwnRowRead(opts, outcome.readStates.get(key), outcome.readSpans.get(key), outcome.readRows.get(key))
  return latchedOr(key, outcome.result, outcome.latchedKeys)
}

/**
 * Tell the caller's `opts.onOwnRowRead` what the post-run `get` of its own
 * row read, when one was made (`read` and its `span` defined), with its Full
 * Row when it read one. A sink that throws is ignored. Never throws.
 */
function tellOwnRowRead(
  opts: FindMissingSweepOptions,
  read: LatchRowState | undefined,
  span: RowReadSpan | undefined,
  reading: OrderedRowReading | undefined,
): void {
  if (read === undefined || span === undefined || opts.onOwnRowRead === undefined) return
  try {
    opts.onOwnRowRead(reading === undefined ? { read, span } : { read, span, reading })
  } catch {
    /* the sink's own failure changes nothing about the run */
  }
}

/** No persona latched by a run's post-run `get`s. */
const NO_LATCHED_KEYS: ReadonlySet<string> = new Set<string>()

/**
 * Whether the post-run `get` of persona `key`'s own row, made by the run its
 * caller started or joined, is a refusal for that caller (
 * this read is one of the `get` sites, and any error but `ErrSpawnNotFound`
 * follows the contract `status`/`get`/`list` rule). Only `key`'s own read
 * counts: another persona's failed read stays in the run's summary line.
 * When `key`'s read failed (`refusedReads`) and the caller joined a run
 * someone else started, the error is first reported under `key`
 * (`reportAgentDirectorError` with `get`), as a joiner's failed sweep is: the
 * `get` ran in the starter's context, so the caller's own attempt had not
 * seen it; the read's wrapper has already raised `key`'s
 * outage flags. Then `refusalAt` with `get` decides: a refusal logs its one
 * line and answers true; any other error answers false (only an UNUSABLE
 * NAME answer carried from the start sweep's run, which latched nothing
 * there; elsewhere that answer latched the persona and is
 * not carried here), and the caller goes on as after any read. A read that answered absent, or no read,
 * answers false. Never throws.
 */
function postRunGetRefusal(
  key: string,
  refusedReads: ReadonlyMap<string, unknown>,
  joined: boolean,
  logPrefix: string,
  ref: string,
): boolean {
  if (!refusedReads.has(key)) return false
  const err = refusedReads.get(key)
  if (joined) reportAgentDirectorError(key, err, 'get')
  return refusalAt(key, err, 'get', logPrefix, 'post-sweep get', ref) !== undefined
}

/**
 * What a sweep answers persona `key`'s caller: `FIND_MISSING_LATCHED` when
 * `key` is in `latchedKeys` or latched now (`personaLatchedNow`), otherwise
 * `answer`. A caller that acts for no persona (`key` undefined) gets `answer`.
 */
function latchedOr(
  key: string | undefined,
  answer: FindMissingResult | undefined,
  latchedKeys: ReadonlySet<string>,
): FindMissingResult | typeof FIND_MISSING_LATCHED | undefined {
  if (key === undefined) return answer
  return latchedKeys.has(key) || personaLatchedNow(key) ? FIND_MISSING_LATCHED : answer
}

/** The run's words in its log lines: `findMissing sweep`, or `bypassing findMissing sweep` for a bypassing run. */
function findMissingSweepWords(kind: FindMissingRunKind): string {
  return kind === FIND_MISSING_RUN_BYPASSING ? 'bypassing findMissing sweep' : 'findMissing sweep'
}

/**
 * The read name a findMissing run gives the old-life hold end line of each
 * row in its `ids`: `<logPrefix>: findMissing sweep`, or
 * `<logPrefix>: bypassing findMissing sweep` for a bypassing run. Pure.
 */
export function findMissingRunReadName(logPrefix: string, bypassing = false): string {
  return `${logPrefix}: ${findMissingSweepWords(bypassing ? FIND_MISSING_RUN_BYPASSING : FIND_MISSING_RUN_ORDINARY)}`
}

/**
 * Start one findMissing run (`sharedFindMissingSweep`): make the call, then,
 * on success, log the run's line, end the old-life hold on each row in the
 * result's `ids` (`noteOldLifeRowRead`; not when the starter's
 * `postRunGetsGo` answered no, as its post-run `get`s are not made then),
 * make the post-run `get`s
 * (`readListedPersonaRows`, whose latched and failed reads the run's outcome
 * carries), memoize the result unless a run started later
 * has been memoized already, and clear the in-flight slot while this run is
 * still in it. On failure only the slot is cleared (while this run is in it)
 * and the error is rethrown to every caller awaiting the run. The caller puts
 * the run in the in-flight slot.
 */
function startFindMissingRun(
  start: () => Promise<FindMissingResult>,
  kind: FindMissingRunKind,
  opts: FindMissingSweepOptions,
  logPrefix: string,
  ref: string,
): FindMissingRun {
  const seq = ++_findMissingRunSeq
  // Assigned before the call below can settle: `start` runs behind an await.
  let run: FindMissingRun | undefined
  const promise = (async (): Promise<FindMissingRunOutcome> => {
    let result: FindMissingResult
    try {
      // The async wrapper turns a synchronous throw from `start` into a rejection.
      result = await (async () => start())()
    } catch (err) {
      if (_findMissingInFlight === run) _findMissingInFlight = null
      throw err
    }
    const at = _now()
    const words = findMissingSweepWords(kind)
    console.error(
      `[slack] ${logPrefix}: ${words} for ${ref} — count=${result.count} ids=[${result.ids.join(',')}] unverified=${result.unverified} unverified_ids=[${result.unverified_ids.join(',')}]`,
    )
    const go = postRunGetsGo(opts)
    // a row in this run's `ids` reads `missing`, which ends an
    // old-life hold on it, whoever made the run; a memo reuse ends nothing new.
    if (go) for (const id of result.ids ?? []) {
      if (opts.protectedIds?.has(id)) continue
      // Old-life authorization survives changes to the current declaration.
      // It permits this hold observation only, never post-run service reads.
      if (id !== opts.oldLifeInstanceId && !personaEligibleNow(ownRowKeyOfRowId(id) ?? id)) continue
      noteOldLifeRowRead(id, { kind: OLD_LIFE_ROW_READ_FIND_MISSING_IDS }, findMissingRunReadName(logPrefix, kind === FIND_MISSING_RUN_BYPASSING))
    }
    const reads = go
      ? await readListedPersonaRows(
          result,
          opts.nextStepGetKey,
          logPrefix,
          `${words} for ${ref}`,
          opts.startSweepRun === true ? START_SWEEP_ROUTED_CONTEXT : undefined,
          opts.postRunGetsGo === undefined ? undefined : () => postRunGetsGo(opts),
          opts.protectedIds,
        )
      : noPostRunReads(logPrefix, `${words} for ${ref}`)
    if (_findMissingLast === null || _findMissingLast.seq < seq) _findMissingLast = { result, at, seq }
    if (_findMissingInFlight === run) _findMissingInFlight = null
    return { result, latchedKeys: reads.latchedKeys, refusedReads: reads.refusedReads, readStates: reads.readStates, readSpans: reads.readSpans, readRows: reads.readRows }
  })()
  run = { seq, kind, promise }
  return run
}

/** The starter's `postRunGetsGo` answer: true when absent, false for any other answer than true or a throw. Never throws. */
function postRunGetsGo(opts: FindMissingSweepOptions): boolean {
  if (opts.postRunGetsGo === undefined) return true
  try {
    return opts.postRunGetsGo() === true
  } catch {
    return false
  }
}

/**
 * A run's post-run reads when its starter's `postRunGetsGo` answered no: no
 * `get` is made, nothing latched and nothing refused, with one line:
 *
 * [slack] <logPrefix>: after the <run> — no post-sweep get is made: its caller stopped
 *
 * Never throws.
 */
function noPostRunReads(logPrefix: string, run: string): PostRunReads {
  console.error(`[slack] ${logPrefix}: after the ${run} — no post-sweep get is made: its caller stopped`)
  return { latchedKeys: NO_LATCHED_KEYS, refusedReads: new Map<string, unknown>(), readStates: new Map<string, LatchRowState>(), readSpans: new Map<string, RowReadSpan>(), readRows: new Map<string, OrderedRowReading>() }
}

/**
 * The persona key whose own row id `id` is (`cscb_<key>`, `personaInstanceId`)
 * when that key is a persona of the applied configuration now (the installed
 * `ConfiguredPersonaQuery`, `configuredReadingOf`); undefined for any other
 * id: another caller's row, a pre-persona row, a non-`cscb_` id, or the
 * `cscb_<key>` of a key outside the applied configuration (C14, C24). With no
 * query installed no id counts. Pure but for the query; never throws.
 */
function configuredPersonaKeyOfRowId(id: unknown): string | undefined {
  const key = ownRowKeyOfRowId(id)
  if (key === undefined) return undefined
  return configuredReadingOf(key).configured ? key : undefined
}

/**
 * The key whose own row id `id` is (`cscb_<key>`, `personaInstanceId`),
 * configured or not; undefined for a non-`cscb_` id or the bare prefix. Pure;
 * never throws.
 */
function ownRowKeyOfRowId(id: unknown): string | undefined {
  if (typeof id !== 'string' || !id.startsWith(PERSONA_INSTANCE_ID_PREFIX)) return undefined
  const key = id.slice(PERSONA_INSTANCE_ID_PREFIX.length)
  if (key === '' || personaInstanceId(key) !== id) return undefined
  return key
}

/**
 * The post-run `get`s of a findMissing run the server made (
 * notes on CSCB's rows): each configured persona's own row listed in
 * `result.unverified_ids` (`configuredPersonaKeyOfRowId`, each persona once,
 * in list order), except `nextStepGetKey`'s, is read with one `get` through
 * the shared own-row read (`readPersonaOwnRow`, through
 * `withOutageDetection` for that persona, whatever persona the run was made
 * for), all at once, and the run waits for every one of them to settle.
 * A listed persona that is already latched when the keys are built
 * (`personaLatchedNow`; a latched query that throws counts as latched) is
 * skipped: no `get`, no latch call, nothing in the answer; its own caller
 * still stops on the latch (`latchedOr`).
 * rule applies at each read: only a `provenance_conflict` note on
 * the persona's own row latches it, and the read logs its note lines
 * (`<logPrefix>: post-sweep get for persona=<key>: …`); a `get` answering
 * UNUSABLE NAME latches it too, and that persona is among
 * the latched ones, so its caller stops (`FIND_MISSING_LATCHED`), except in
 * the start sweep's run (`unusableNameRoutedIn` set), where that answer is
 * routed (its routed line), latches nothing and is carried as a
 * failed read below. A `get`
 * answering absent changes nothing. A `get` failing with any other error is carried
 * in the answer (`refusedReads`) for that persona's own caller to handle
 * (`postRunGetRefusal`); for every other caller it is only listed in the
 * line below. Neither ever fails the run, is memoized as a failure or stops
 * the other `get`s. No `get` is made for any other id. `actGoes`, when
 * given (the starter's `postRunGetsGo`), is asked as each `get` settles
 * (`OwnRowReadSite.actGoes`): a `get` that settles once it answers no is
 * not acted on: no latch, clear or episode end, nothing
 * latched or carried in the answer, and `not acted on (its caller stopped)`
 * in the line below. When at least one
 * listed persona was read or skipped, one line lists every one of them, in
 * `unverified_ids` order, with what its read answered or that it was skipped
 * (persona references only; a refused read carries the redacting
 * describer's text):
 *
 * [slack] <logPrefix>: after the <run> — one get of each configured persona's own row in unverified_ids: persona=<key> <read|latched|absent|refused (<failure>)|skipped (latched)|not acted on (its caller stopped)>, …
 *
 * where `<run>` is `findMissing sweep for <ref>` or `bypassing findMissing
 * sweep for <ref>`. No line is logged when no configured persona is listed.
 * Answers the personas whose read latched (`OwnRowRead.latched`, or the
 * `latched` answer), the personas whose read failed, each with its error,
 * and the personas whose read found the row (its state) or no row, each with
 * what it found (`PostRunReads.readStates`; a finished read
 * there voids the dead evidence of that persona's caller).
 * Never throws.
 */
async function readListedPersonaRows(
  result: FindMissingResult,
  nextStepGetKey: string | undefined,
  logPrefix: string,
  run: string,
  unusableNameRoutedIn: string | undefined,
  actGoes: (() => boolean) | undefined,
  protectedIds?: ReadonlySet<string>,
): Promise<PostRunReads> {
  const latchedKeys = new Set<string>()
  const refusedReads = new Map<string, unknown>()
  const readStates = new Map<string, LatchRowState>()
  const readSpans = new Map<string, RowReadSpan>()
  const readRows = new Map<string, OrderedRowReading>()
  // The personas whose `get` settled after the starter stopped: not acted on.
  const notActed = new Set<string>()
  const siteFor = (key: string): OwnRowReadSite => {
    const base: OwnRowReadSite =
      unusableNameRoutedIn === undefined
        ? { site: logPrefix, what: 'post-sweep get' }
        : { site: logPrefix, what: 'post-sweep get', unusableNameRoutedIn }
    if (actGoes === undefined) return base
    return {
      ...base,
      actGoes: () => {
        const goes = actGoes()
        if (!goes) notActed.add(key)
        return goes
      },
    }
  }
  // One entry per listed configured persona, in `unverified_ids` order: what
  // its `get` answered, or that it was skipped because it was already latched.
  const entries: string[] = []
  try {
    const listed: { readonly key: string; readonly skipped: boolean }[] = []
    for (const id of result.unverified_ids ?? []) {
      const key = configuredPersonaKeyOfRowId(id)
      if (key === undefined || protectedIds?.has(id) || !personaEligibleNow(key) || key === nextStepGetKey || listed.some((l) => l.key === key)) continue
      // An already-latched persona gets no `get` (a latched query that throws counts as latched).
      listed.push({ key, skipped: personaLatchedNow(key) })
    }
    const toRead = listed.filter((l) => !l.skipped).map((l) => l.key)
    // each `get`'s span, so a caller that joined this run can order its row against its own readings.
    const spans = new Map<string, RowReadSpan>()
    const settled = await Promise.allSettled(toRead.map(async (key) => {
      const issued = nextRowReadOrder()
      const read = await readPersonaOwnRow(key, siteFor(key))
      spans.set(key, { issued, returned: nextRowReadOrder() })
      return read
    }))
    const entryOf = new Map<string, string>()
    settled.forEach((outcome, i) => {
      const key = toRead[i]
      if (outcome.status === 'rejected') {
        // Not reached (`readPersonaOwnRow` never throws); that persona is left out of the line.
        console.error(`[slack] ${logPrefix}: after the ${run} — the post-sweep gets failed: ${describeThrownValue(outcome.reason)}`)
        return
      }
      if (notActed.has(key)) {
        // settled after the starter stopped; neither latched nor carried.
        entryOf.set(key, `${keyRef(key)} not acted on (its caller stopped)`)
        return
      }
      const ownRead = outcome.value
      if (ownRead.kind === OWN_ROW_READ_SKIPPED) return
      if (ownRead.kind === OWN_ROW_READ_ROW) {
        if (ownRead.latched) latchedKeys.add(key)
        else {
          readStates.set(key, latchRowStateRead(ownRead.row.state))
          // the whole reading with its span, for the caller to order against its own.
          const span = spans.get(key)
          if (span !== undefined) {
            readSpans.set(key, span)
            readRows.set(key, { row: ownRead.row, span })
          }
        }
        entryOf.set(key, `${keyRef(key)} ${ownRead.latched ? 'latched' : 'read'}`)
      } else if (ownRead.kind === OWN_ROW_READ_LATCHED) {
        // an UNUSABLE NAME answer latched the persona, so its caller stops.
        latchedKeys.add(key)
        entryOf.set(key, `${keyRef(key)} latched`)
      } else if (ownRead.kind === OWN_ROW_READ_ABSENT) {
        readStates.set(key, LATCH_ROW_STATE_NO_ROW)
        // no row, with its span: the caller orders it too before it replaces a last read.
        const span = spans.get(key)
        if (span !== undefined) readSpans.set(key, span)
        entryOf.set(key, `${keyRef(key)} absent`)
      } else {
        refusedReads.set(key, ownRead.error)
        entryOf.set(key, `${keyRef(key)} refused (${describeAdFailureForLog(ownRead.error)})`)
      }
    })
    for (const { key, skipped } of listed) {
      const entry = skipped ? `${keyRef(key)} skipped (latched)` : entryOf.get(key)
      if (entry !== undefined) entries.push(entry)
    }
  } catch (err) {
    // Not reached (nothing above throws); a throw ends the reads with what was read.
    console.error(`[slack] ${logPrefix}: after the ${run} — the post-sweep gets failed: ${describeThrownValue(err)}`)
  }
  if (entries.length > 0) {
    console.error(
      `[slack] ${logPrefix}: after the ${run} — one get of each configured persona's own row in unverified_ids: ${entries.join(', ')}`,
    )
  }
  return { latchedKeys, refusedReads, readStates, readSpans, readRows }
}

/**
 * The bypassing findMissing run for persona `key`: a new
 * `findMissing({})` call through `withOutageDetection` for `key`, whatever is
 * memoized or in flight; its result is memoized for later ordinary callers,
 * and ordinary callers arriving while it is in flight join it. After it, each
 * configured persona's own row listed in `unverified_ids` is read with one
 * `get` (`readListedPersonaRows`), except `nextStepGetKey`'s, the row the
 * caller's own next step reads with a `get`, and the row of a persona already
 * latched then, which is skipped with no `get`. Exactly these runs bypass, and
 * this is their one entry:
 *
 * - the live-row sequence's runs and an old-life wait's runs
 * ;
 * - the pending-row rule's runs;
 * - the run before the single retry that follows a latch re-check whose probe
 *   found the condition cleared, and the run after a latch clears by the
 * re-check's step 1 or by `clear-latch`.
 *
 * The live-row sequence's dependency builder binds it for the sequence's runs
 * (`buildLiveRowSequenceDeps`, with the persona's key as the next-step
 * `get`). Every other findMissing caller is an ordinary run.
 *
 * Answers as `reconcileMissingSweep` does: the result, `FIND_MISSING_REFUSED`
 * for a refusal of the run or of the post-run `get` of `key`'s own row (
 * the caller stops its attempt),
 * `FIND_MISSING_LATCHED` when `key` is latched once the run is done (
 * the caller calls nothing more for it), or undefined for any other
 * failure, which is logged and never memoized and leaves the earlier memoized
 * result in place. A persona already latched before the run gets
 * `FIND_MISSING_LATCHED` too, whatever the run found (a refusal still answers
 * `FIND_MISSING_REFUSED`); a successful run's result is still memoized. Never
 * throws.
 *
 * @param key the persona the run is made for: its outage key and log context.
 * @param logPrefix distinguishes the call site in the log lines.
 * @param nextStepGetKey the persona whose own row the caller reads next with a `get`, if any.
 * @param call how the run's call is made (`FindMissingCallOptions`: an old-life wait's arms nothing for its old key).
 */
export async function bypassingFindMissingSweep(
  key: string,
  logPrefix: string,
  nextStepGetKey?: string,
  call?: FindMissingCallOptions,
): Promise<FindMissingSweepAnswer> {
  try {
    return await reconcileMissingSweep(key, logPrefix, keyRef(key), {
      kind: FIND_MISSING_RUN_BYPASSING,
      nextStepGetKey,
      oldLifeInstanceId: call?.outage?.oldLife === true ? call.oldLifeInstanceId : undefined,
    }, call)
  } catch (err) {
    // Not reached (`reconcileMissingSweep` never throws).
    console.error(`[slack] ${logPrefix}: bypassing findMissing sweep failed for ${keyRef(key)}: ${describeThrownValue(err)} — proceeding`)
    return undefined
  }
}

/**
 * The reading of one row in a findMissing result: agent-director
 * marked it `missing` (it is in `ids`).
 */
export const FIND_MISSING_ROW_MARKED_MISSING = 'marked-missing'
/** The row was judged and left live (it is in `unverified_ids`). */
export const FIND_MISSING_ROW_LEFT_LIVE = 'judged-left-live'
/**
 * The row was not judged: it was `pending` when last read and is in neither
 * list (inside the host's grace period, or its launch's worker process is
 * alive). Retry later; never a reason to escalate, alert or kill.
 */
export const FIND_MISSING_ROW_NOT_JUDGED = 'not-judged'
/** The row was judged alive: it was not `pending` when last read and is in neither list. */
export const FIND_MISSING_ROW_JUDGED_ALIVE = 'judged-alive'

/** What a findMissing result says of one row (`readFindMissingRow`). */
export type FindMissingRowReading =
  | typeof FIND_MISSING_ROW_MARKED_MISSING
  | typeof FIND_MISSING_ROW_LEFT_LIVE
  | typeof FIND_MISSING_ROW_NOT_JUDGED
  | typeof FIND_MISSING_ROW_JUDGED_ALIVE

/**
 * What findMissing result `result` says of row `id`, whose state was
 * `stateBefore` as last read before the run (HO C2 step 2,
 * C14, C21, C23):
 *
 * - in `ids` → `FIND_MISSING_ROW_MARKED_MISSING`: marked `missing`;
 * - in `unverified_ids` → `FIND_MISSING_ROW_LEFT_LIVE`: judged and left live;
 * - in neither, `stateBefore` `pending` → `FIND_MISSING_ROW_NOT_JUDGED`: the
 *   run did not judge it (the row is inside the host's grace period, or its
 *   launch's worker process is alive);
 * - in neither, any other `stateBefore` → `FIND_MISSING_ROW_JUDGED_ALIVE`.
 *
 * `stateBefore` is required: a caller with no state read for the row has no
 * reading to ask for.
 *
 * "Not judged" means retry later, whatever time has passed, and is never a
 * reason to escalate, alert or kill. Pure: no state,
 * no call, no log line; never throws.
 */
export function readFindMissingRow(
  result: Pick<FindMissingResult, 'ids' | 'unverified_ids'>,
  id: string,
  stateBefore: string,
): FindMissingRowReading {
  if ((result.ids ?? []).includes(id)) return FIND_MISSING_ROW_MARKED_MISSING
  if ((result.unverified_ids ?? []).includes(id)) return FIND_MISSING_ROW_LEFT_LIVE
  return stateBefore === AGENT_DIRECTOR_PENDING_STATE ? FIND_MISSING_ROW_NOT_JUDGED : FIND_MISSING_ROW_JUDGED_ALIVE
}

/**
 * the escalate-dead → internal-sweep entry point, and
 * the single reusable place for it (do NOT inline the sweep at another call
 * site).
 *
 * When the tick/restart path escalates a persona as dead while its AD row
 * still looks alive (an `EscalateDeadVerdict`: a GONE answer, a refused
 * keystroke, a row found absent at a pane read, or a prompt row's tmux
 * session not found; 'dead-session' → 'escalate-dead'), CSCB
 * recovers itself instead of silently waiting on the external
 * `~/startup/find-missing-loop.sh`: emit an operator-visible log line, then run
 * the memoized, ordinary `reconcileMissingSweep`. The
 * sweep may reconcile the frozen `working` row to `missing`; when the restart
 * run's second liveness probe then reads `dead`, it relaunches at
 * once, making its checked kill first only after a verdict that is dead
 * evidence and a re-probe of `ErrSystemInstallDisappeared`, which reads no
 * row; a re-probe that read the row voids the verdict, so the relaunch has
 * no kill and carries none. It may also leave the row live (in
 * `unverified_ids`, or, when `pending`, not judged), and the row may stay
 * live for further ticks: nothing promises that the re-probe or a later tick
 * reads it dead. A re-probe reading `pending` or `unknown`
 * leaves the relaunch undone (`unknown` arms the retry timer); one that still
 * reads `live` ends the run with no kill, launch or counted failure, and each
 * later escalate-dead tick sweeps again here, with no step beyond the sweep,
 * while the restart path counts those re-probes and posts the slow-recovery
 * notice once after 3 such ticks. After a run the sweep makes,
 * each configured persona's own row left in `unverified_ids` is read with one
 * `get`, and only a `provenance_conflict` note there latches; the restart run
 * asks the latch right after the 'escalate-dead' verdict, before its re-probe,
 * so a persona latched that way gets no further agent-director call, and again right before its kill (src/restart.ts). The external
 * loop remains belt-and-braces; removing it is a separate operator decision.
 *
 * The log line is emitted UNCONDITIONALLY here — before/outside the memoized
 * helper — because a memo hit returns silently and a sweep failure logs only
 * the generic failure line; an operator must see that recovery was triggered on
 * every escalate-dead verdict. `reconcileMissingSweep` stays module-private;
 * this wrapper, `sweepDeadTmuxChannelWithCause` and the bypassing entry
 * (`bypassingFindMissingSweep`) are its only exports.
 *
 * Never throws: `reconcileMissingSweep` already logs and swallows its own
 * failures (and does not memoize them, so a later escalate-dead tick's sweep
 * runs again).
 *
 * @param key the dead-tmux persona's key (log context; the sweep itself is
 * whole-store, so one in-flight sweep serves the fleet —).
 * @param verdict why the persona was escalated; the log line names it and
 * says what it proves (`ESCALATE_DEAD_EVIDENCE`).
 */
export async function sweepDeadTmuxChannel(key: string, verdict: EscalateDeadVerdict): Promise<void> {
  await sweepDeadTmuxChannelWithCause(key, verdict)
}

/**
 * `sweepDeadTmuxChannel`, also saying whether the sweep was refused (
 * `FIND_MISSING_REFUSED`: the run, or the post-run `get` of the
 * persona's own row). The restart path's reconnect adapter
 * (`src/server.ts`) then answers `transient` instead of `escalate-dead`, so
 * the restart run neither re-probes nor kills nor relaunches the persona. A
 * persona latched once the sweep is done (`FIND_MISSING_LATCHED`) answers as
 * an unrefused sweep: the restart run asks the latch right after the
 * 'escalate-dead' verdict, before its re-probe, and stops there with no
 * further agent-director call.
 */
export async function sweepDeadTmuxChannelWithCause(key: string, verdict: EscalateDeadVerdict): Promise<{ refused?: true }> {
  console.error(escalateDeadSweepLine(key, verdict))
  return (await reconcileMissingSweep(key, 'escalate-dead')) === FIND_MISSING_REFUSED ? { refused: true } : {}
}

/**
 * The escalate-dead line `sweepDeadTmuxChannelWithCause` logs before each
 * sweep: the persona reference, the verdict and what it
 * observed (`ESCALATE_DEAD_EVIDENCE`). It names no outcome: the row may stay
 * live for further ticks, each escalate-dead tick sweeping again.
 */
export function escalateDeadSweepLine(key: string, verdict: EscalateDeadVerdict): string {
  return `[slack] escalate-dead: ${keyRef(key)} verdict=${verdict} — ${ESCALATE_DEAD_EVIDENCE[verdict]}, triggering internal findMissing reconciliation (the row may stay live for further ticks, each escalate-dead tick sweeping again; ~/startup/find-missing-loop.sh is belt-and-braces)`
}

/**
 * Why the restart path's reconnect adapter escalated a persona as dead, by
 * what the verdict came from:
 * - from a GONE answer (`ErrTmuxSendKeys`, or `ErrTmuxCaptureFailed` at a
 *   pane read: agent-director found no session or pane of the row's launch,
 *):
 *   - `dead-session`: the reconnect's one `send-keys` answered
 * `ErrTmuxSendKeys` (cause `tmux-gone`);
 *   - `prompt-row-tmux-gone`: its row reads `ask_user` or
 *     `check_permission` and the prompt-row verdict's one-line `read-pane`
 * answered GONE;
 * - from a refusal: `row-not-interactive`, agent-director refused the
 *   reconnect's keystrokes as not interactive (`ErrSpawnNotInteractive`,
 *): a route into the restart path's decision only, which kills
 * nothing because of it;
 * - from a row read: `row-absent-at-pane-read`, the row was absent
 *   (`ErrSpawnNotFound`) at the prompt-row verdict's `read-pane`, which takes the GONE
 * column without being a GONE, or at the reconnect's
 * `send-keys` (cause `row-absent`); or
 *   `row-read-finished`, the fresh row after a dialog-held reconnect's
 *   liveness sweep read `ended` or `missing`.
 * Neither a GONE nor a refusal as not interactive nor a row
 * read proves the worker's process gone, and every evidence text
 * (`ESCALATE_DEAD_EVIDENCE`) says only what was observed. Each verdict
 * records its origin as one of the labels above, apart from its evidence
 * text. Only the GONE-based verdicts are dead evidence (`isDeadEvidence`,
 *); `row-not-interactive`, `row-read-finished` and `row-absent-at-pane-read` never
 * are, and never by themselves lead to a kill, a delete or a live-row
 * sequence.
 */
export type EscalateDeadVerdict = (typeof ESCALATE_DEAD_VERDICTS)[number]

/**
 * Every `EscalateDeadVerdict`, in one runtime list, so a test iterates the
 * values themselves.
 */
export const ESCALATE_DEAD_VERDICTS = Object.freeze([
  'dead-session',
  'row-not-interactive',
  'row-read-finished',
  'row-absent-at-pane-read',
  'prompt-row-tmux-gone',
] as const)

/**
 * The escalate-dead verdict of a row found absent (`ErrSpawnNotFound`) at a
 * pane read or at the reconnect's `send-keys` (cause
 * `row-absent`).
 */
export const ESCALATE_DEAD_ROW_ABSENT_AT_PANE_READ = 'row-absent-at-pane-read' satisfies EscalateDeadVerdict

/**
 * What each escalate-dead verdict observed, for its log line
 * (`sweepDeadTmuxChannelWithCause`): exactly one text per verdict.
 * No text says a tmux session or a worker is provably dead: a GONE says that
 * agent-director found no session or pane of the row's launch, an absent row
 * that the row read found none, and `row-not-interactive` that
 * agent-director refused the keystrokes as not interactive, which does not
 * prove the worker gone (a
 * finished row, or a `pending` row whose session may be another launch's,
 *). The GONE-based verdicts (`dead-session`,
 * `prompt-row-tmux-gone`) are
 * dead evidence; the refusal (`row-not-interactive`) and the row read
 * (`row-absent-at-pane-read`) never are (
 * `isDeadEvidence`).
 */
export const ESCALATE_DEAD_EVIDENCE: Readonly<Record<EscalateDeadVerdict, string>> = Object.freeze({
  'dead-session':
    "agent-director's send-keys answered GONE (ErrTmuxSendKeys) at the /mcp reconnect: no session of the row's launch was found",
  'row-not-interactive':
    "row not interactive (agent-director refused the /mcp reconnect keystrokes as not interactive: the row finished, or a pending row's session may be another launch's; this does not prove the worker gone)",
  'row-read-finished':
    "agent-director's row read after reconciling a dialog-held reconnect found the row ended or missing: a row read, not a GONE",
  'row-absent-at-pane-read':
    "its agent-director row was absent (ErrSpawnNotFound) at the pane read or the /mcp reconnect's send-keys: a row read, not a GONE",
  'prompt-row-tmux-gone':
    "agent-director's read-pane found no pane of the row's launch (GONE) on its ask_user or check_permission row",
})

/**
 * The escalate-dead verdict the restart path's reconnect adapter sweeps with
 * for a `dead-session` reconnect of cause `cause`:
 * `tmux-gone` gives `dead-session`, `row-not-interactive` gives
 * `row-not-interactive`, `row-read-finished` stays `row-read-finished`,
 * and `row-absent` gives `row-absent-at-pane-read`,
 * never `tmux-gone`'s verdict, so each verdict keeps its cause's dead
 * evidence answer. Pure.
 */
export function escalateDeadVerdictOfCause(cause: ReconnectDeadSessionCause): EscalateDeadVerdict {
  switch (cause) {
    case DEAD_SESSION_CAUSE_TMUX_GONE:
      return 'dead-session'
    case DEAD_SESSION_CAUSE_ROW_NOT_INTERACTIVE:
      return 'row-not-interactive'
    case DEAD_SESSION_CAUSE_ROW_READ_FINISHED:
      return 'row-read-finished'
    case DEAD_SESSION_CAUSE_ROW_ABSENT:
      return ESCALATE_DEAD_ROW_ABSENT_AT_PANE_READ
  }
}

// ---------------------------------------------------------------------------
// Dead evidence
// ---------------------------------------------------------------------------

/** What a path's dead evidence is decided on: a `dead-session` cause or an escalate-dead verdict. */
export type DeadEvidenceSource = DeadSessionCause | EscalateDeadVerdict

/** `CarriedDeadEvidence.source` when a path carries no cause or verdict. */
export const DEAD_EVIDENCE_NONE = 'none'

/**
 * Whether `source`, a `dead-session` cause or an escalate-dead verdict, is
 * dead evidence for the persona: true exactly for the
 * GONE-based ones, a `dead-session` caused by `ErrTmuxSendKeys`
 * (`tmux-gone`, and the reconnect adapter's verdict for it, `dead-session`)
 * or by a pane read's `ErrTmuxCaptureFailed` (`prompt-row-tmux-gone`, and the ladder action's
 * `prompt-row-ladder-gone`). False for the refusal as not interactive
 * (`row-not-interactive`), for the row reads (`row-absent`,
 * `row-absent-at-pane-read`, `row-read-finished`), for
 * `DEAD_EVIDENCE_NONE` and for any value it does not know (fail safe). The
 * switch is exhaustive: a new cause or verdict fails the typecheck until it
 * is decided here. Decided by value alone. Pure; never throws.
 */
export function isDeadEvidence(source: string | undefined): boolean {
  const value = source as DeadEvidenceSource
  switch (value) {
    case DEAD_SESSION_CAUSE_TMUX_GONE:
    case DEAD_SESSION_CAUSE_PROMPT_ROW_LADDER_GONE:
    case 'dead-session':
    case 'prompt-row-tmux-gone':
      return true
    case DEAD_SESSION_CAUSE_ROW_NOT_INTERACTIVE:
    case DEAD_SESSION_CAUSE_ROW_ABSENT:
    case DEAD_SESSION_CAUSE_ROW_READ_FINISHED:
    case ESCALATE_DEAD_ROW_ABSENT_AT_PANE_READ:
      return false
    default: {
      // Every known value is decided above, so `value` is `never` here; at
      // run time an unknown value (or none) is not dead evidence.
      const undecided: never = value
      void undecided
      return false
    }
  }
}

/**
 * The dead evidence a recovery path carries: the cause or
 * verdict that proved its `dead-session` or escalate-dead verdict, or
 * `DEAD_EVIDENCE_NONE`, and whether it is dead evidence. Built only by
 * `carriedDeadEvidenceOf`, so `evidence` is always `isDeadEvidence(source)`:
 * the type carries a type-only brand (`carriedDeadEvidenceBrand`, never
 * present at run time) that only `carriedDeadEvidenceOf` and
 * `CARRIED_DEAD_EVIDENCE_NONE` supply, so an object literal built by hand
 * fails the typecheck. The restart path carries it across its dependencies
 * as an opaque value (`src/restart.ts` imports the type only).
 * Dead evidence covers one life: once the path that holds it reads P's row
 * `ended`, `missing` or gone, or, for a verdict carried in, a reconnect
 * answers `row-not-interactive`, it is void for the rest of that attempt
 * (`voidDeadEvidence` in the collision ladder; the restart path's own kill
 * decision, `killBeforeRelaunch` in `src/restart.ts`).
 */
export interface CarriedDeadEvidence {
  readonly source: DeadEvidenceSource | typeof DEAD_EVIDENCE_NONE
  readonly evidence: boolean
  readonly [carriedDeadEvidenceBrand]: true
}

/**
 * The brand on `CarriedDeadEvidence`: declared only, so it has no run-time
 * value and no module outside this one can name it.
 */
declare const carriedDeadEvidenceBrand: unique symbol

/** A path that carries no cause or verdict: never dead evidence. */
export const CARRIED_DEAD_EVIDENCE_NONE: CarriedDeadEvidence = brandCarriedDeadEvidence(DEAD_EVIDENCE_NONE, false)

/**
 * The frozen value `{ source, evidence }`, typed with the brand. The one place the brand is applied; callers are
 * `carriedDeadEvidenceOf` and `CARRIED_DEAD_EVIDENCE_NONE`.
 */
function brandCarriedDeadEvidence(source: CarriedDeadEvidence['source'], evidence: boolean): CarriedDeadEvidence {
  return Object.freeze({ source, evidence }) as CarriedDeadEvidence
}

/**
 * The carried dead evidence of `source`:
 * `CARRIED_DEAD_EVIDENCE_NONE` for none (absent or `DEAD_EVIDENCE_NONE`),
 * else the source with `isDeadEvidence`'s answer. Pure.
 */
export function carriedDeadEvidenceOf(source: DeadEvidenceSource | typeof DEAD_EVIDENCE_NONE | undefined): CarriedDeadEvidence {
  if (source === undefined || source === DEAD_EVIDENCE_NONE) return CARRIED_DEAD_EVIDENCE_NONE
  return brandCarriedDeadEvidence(source, isDeadEvidence(source))
}

/**
 * `carried`'s cause or verdict and whether it counts as dead evidence, as
 * the dead-session lines name it: `cause=<source>: dead
 * evidence (GONE-based)`, `cause=<source>: not dead evidence`, or `no cause
 * carried: not dead evidence`. Decided again from the source
 * (`isDeadEvidence`), so a value cast past the brand says what it is. Pure.
 */
export function describeDeadEvidence(carried: CarriedDeadEvidence): string {
  if (carried.source === DEAD_EVIDENCE_NONE) return 'no cause carried: not dead evidence'
  return isDeadEvidence(carried.source)
    ? `cause=${carried.source}: dead evidence (GONE-based)`
    : `cause=${carried.source}: not dead evidence`
}

/**
 * The collision ladder's one line for a dead-session route:
 * persona `ref`'s row, read `state`, goes to resume/fresh-spawn
 * (`resumeOrFreshSpawn`); `own` is the route's own cause and `carriedIn` the
 * escalate-dead verdict the restart path carried into the launch
 * (`CARRIED_DEAD_EVIDENCE_NONE` when none), and the line says whether the
 * path holds dead evidence (either does), unless `voidedBy` names the read
 * or the answer that voids it (dead evidence covers one life): then the path
 * holds none, as `resumeOrFreshSpawn` takes it (`voidDeadEvidence`).
 */
export function deadSessionRouteLine(
  ref: string,
  state: string,
  own: CarriedDeadEvidence,
  carriedIn: CarriedDeadEvidence,
  voidedBy?: string,
): string {
  const carried = carriedIn.source === DEAD_EVIDENCE_NONE ? '' : `; the restart path carried in ${describeDeadEvidence(carriedIn)}`
  const anyEvidence = isDeadEvidence(own.source) || isDeadEvidence(carriedIn.source)
  const holds = !anyEvidence
    ? 'holds no dead evidence'
    : voidedBy === undefined
      ? 'holds dead evidence'
      : `holds no dead evidence: ${voidedBy}, which voids it`
  return `[slack] spawnForPersona: dead session for ${ref} (state=${state}) — ${describeDeadEvidence(own)}${carried}; the path ${holds}; recovering via resume/fresh-spawn`
}

/**
 * The line logged once for each piece of dead evidence a recovery path voids
 * (dead evidence covers one life): persona `ref`'s
 * cause or verdict `voided` is void for the rest of the attempt because of
 * `voidedBy`, the read (`deadEvidenceVoidingRead`) or the answer
 * (`DEAD_EVIDENCE_VOIDED_BY_RESUME_NOT_FOUND`,
 * `DEAD_EVIDENCE_VOIDED_BY_ROW_NOT_INTERACTIVE`,
 * `DEAD_EVIDENCE_VOIDED_BY_REUSE_COLLISION_RERUN`,
 * `DEAD_EVIDENCE_VOIDED_BY_RETIRED_KEY_FIRST_LAUNCH`) that voided it:
 * `[slack] spawnForPersona: <ref>'s dead evidence (<describeDeadEvidence>) is void for the rest of this attempt — <voidedBy>; a later live reading of the row is a launch that evidence never saw, handled as on a path with no dead evidence`
 */
export function deadEvidenceVoidedLine(ref: string, voided: CarriedDeadEvidence, voidedBy: string): string {
  return `[slack] spawnForPersona: ${ref}'s dead evidence (${describeDeadEvidence(voided)}) is void for the rest of this attempt — ${voidedBy}; a later live reading of the row is a launch that evidence never saw, handled as on a path with no dead evidence`
}

/**
 * The words naming a read of persona P's row that voids the path's dead
 * evidence: `<by> read the row <state>`, or `<by> found no
 * row (ErrSpawnNotFound)`. `by` names the read (`DEAD_EVIDENCE_READ_BY_*`,
 * `deadEvidenceReadByCause`); `read` is what it found. Pure.
 */
export function deadEvidenceVoidingRead(by: string, read: LatchRowState): string {
  return read.kind === LATCH_ROW_STATE_KIND_NO_ROW
    ? `${by} found no row (ErrSpawnNotFound)`
    : `${by} read the row ${describeLatchRowState(read)}`
}

/** The read that gave `resumeOrFreshSpawn` its finished state last read, when its caller names none. */
export const DEAD_EVIDENCE_READ_BY_PATH = "the path's last read"
/** The collision ladder's collision `get`. */
export const DEAD_EVIDENCE_READ_BY_COLLISION_GET = 'the collision get'
/** ladder action's re-read after its find-missing run (`launchOnPromptRow`). */
export const DEAD_EVIDENCE_READ_BY_PROMPT_ROW_REREAD = "the prompt-row ladder action's re-read after its find-missing run"
/** The `get` makes of P's own row after the path's own find-missing run, before its `resume`. */
export const DEAD_EVIDENCE_READ_BY_POST_SWEEP_GET = "the get of its own row after the path's find-missing run"

/**
 * The read behind a dead-session route whose cause is a row read: `row-absent` (the reconnect's `send-keys` or the
 * working-row wait found no row) or `row-read-finished` (the working-row
 * wait read the row finished). Pure.
 */
export function deadEvidenceReadByCause(cause: DeadSessionCause): string {
  return `the read behind its dead-session cause (cause=${cause})`
}

/**
 * The one re-run of get-then-act a reuse collision gives
 * carries no dead evidence: the reuse was made on a row the path
 * took as finished, and the re-run's collision `get` reads whatever life
 * holds the row now.
 */
export const DEAD_EVIDENCE_VOIDED_BY_REUSE_COLLISION_RERUN =
  'the reuse spawn collided, and the re-run of get-then-act it gives carries no dead evidence'

/**
 * A retired key's first launch is a reuse spawn that starts
 * a new life, so the get-then-act its collision enters carries no dead
 * evidence: a live row there is judged afresh.
 */
export const DEAD_EVIDENCE_VOIDED_BY_RETIRED_KEY_FIRST_LAUNCH =
  "the retired key's first launch is a reuse spawn that starts a new life, which the evidence never saw, so the get-then-act its collision enters carries no dead evidence"

/** `resume` answered `ErrSpawnNotFound`: the row is gone, a voiding read. */
export const DEAD_EVIDENCE_VOIDED_BY_RESUME_NOT_FOUND = 'resume answered ErrSpawnNotFound: the row is gone'

/**
 * A reconnect's `send-keys` answered `ErrSpawnNotInteractive`
 * (`row-not-interactive`), which voids a verdict the
 * path carries in (HO §2 mapping row 20).
 */
export const DEAD_EVIDENCE_VOIDED_BY_ROW_NOT_INTERACTIVE =
  "the reconnect's send-keys answered ErrSpawnNotInteractive (row-not-interactive): the row is finished, or pending under a launch the verdict never saw"

// ---------------------------------------------------------------------------
// Rows waiting on a prompt whose session may be gone
// ---------------------------------------------------------------------------

/**
 * how long the restart path holds back from a persona whose row reads
 * `ask_user` or `check_permission` while its one-line `read-pane` answers a
 * pane or is taken as alive (UNAVAILABLE, CONFIG or UNCLASSIFIED
 *), before each further deferral first runs the memoized
 * findMissing sweep and reads the row again (`checkPromptRowDeferral`). A
 * session that dies under a prompt keeps its row in that state:
 * agent-director only refreshes a row at SessionEnd and leaves reaping to its
 * sweep. A read that finds no pane of the row's launch (GONE) escalates at
 * once; this bounds what the read cannot tell: a pane does not show whether
 * a claude process still runs in it, and a read that could not answer is no
 * proof either way. Measured from the first deferral of the
 * run, on the session manager's clock (`_now`).
 */
export const PROMPT_ROW_SWEEP_AFTER_MS = 10 * 60 * 1000

/**
 * When each persona's current run of deferrals on its `ask_user` or
 * `check_permission` row began (on the session manager's clock
 * `_now`): the first time the restart path held back from the row on a pane
 * or a read taken as alive (`checkPromptRowDeferral`). It ends
 * (`endPromptRowDeferral`) when the row reads another state, when its
 * `read-pane` finds no pane of the row's launch (GONE) or finds no row, when
 * the row is escalated, when any launch for the persona starts, and with the
 * persona's not-connected episode (`forgetNotConnectedEpisode`). A failed
 * status call, a latched persona and a read answering ENVIRONMENT neither
 * extend nor end it.
 */
const promptRowDeferredSince = new Map<string, number>()

/**
 * Start persona `key`'s run in `runs` at its first deferral, and return how
 * long the prompt-row deferral run has lasted (ms, on `_now`).
 */
function noteDeferralRun(runs: Map<string, number>, key: string): number {
  const now = _now()
  let since = runs.get(key)
  if (since === undefined) {
    since = now
    runs.set(key, since)
  }
  return now - since
}

/**
 * end persona `key`'s run of deferrals on its prompt row, so a later
 * deferral starts a new one. Silent; other personas are untouched.
 */
export function endPromptRowDeferral(key: string): void {
  promptRowDeferredSince.delete(key)
}

/** A finished row state: agent-director ended the row or marked it missing (a row read, never dead evidence). */
function isDeadRowState(state: string | undefined): state is 'ended' | 'missing' {
  return state === 'ended' || state === 'missing'
}

/**
 * run the memoized findMissing sweep, then read persona
 * `key`'s row state again. Returns that state, or undefined when the read
 * failed (logged with `logPrefix` and `ref`). A failed sweep logs its own
 * line, and the row is read anyway, except a refused one (the
 * run refused, or the post-run `get` of the persona's own row):
 * then nothing is read and `FIND_MISSING_REFUSED` is returned. When the
 * persona is latched once the sweep is done (`FIND_MISSING_LATCHED`: a
 * post-run `get` of its row latched it, or the latch answers it
 * latched), nothing is read, one line is logged and
 * `FIND_MISSING_LATCHED` is returned:
 *
 * [slack] <logPrefix>: <ref> is latched after the findMissing sweep — its row is not read; nothing more is called for it
 *
 * The row is read through the shared own-row `status` read
 * (`readPersonaOwnRowStatus`): a read that latched the
 * persona (an UNUSABLE NAME answer, or its own row reading
 * `pending` with no launch start, logged there) answers
 * `FIND_MISSING_LATCHED` too, and its caller makes no further call and never
 * escalates. So does a persona latched elsewhere while that read was awaited
 * (`latchedAfterOwnRowRead`), whatever the read gave, with
 * one line:
 *
 * [slack] <logPrefix>: <ref> is latched after its status read after the findMissing sweep — nothing more is called for it
 *
 * Never throws.
 */
async function reconcileAndReadRowState(
  key: string,
  logPrefix: string,
  ref: string,
  onOwnRowRead?: (observation: OwnRowObservation) => void,
): Promise<string | typeof FIND_MISSING_REFUSED | typeof FIND_MISSING_LATCHED | undefined> {
  // `onOwnRowRead`, when given, is told what the sweep's post-run `get` of
  // the row read, with its span and Full Row; the status read stays state-only.
  const sweep = await reconcileMissingSweep(key, logPrefix, ref, onOwnRowRead === undefined ? {} : { onOwnRowRead })
  if (sweep === FIND_MISSING_REFUSED) return FIND_MISSING_REFUSED
  if (sweep === FIND_MISSING_LATCHED) {
    console.error(
      `[slack] ${logPrefix}: ${ref} is latched after the findMissing sweep — its row is not read; nothing more is called for it`,
    )
    return FIND_MISSING_LATCHED
  }
  // P's own row through the shared own-row `status` read.
  const what = 'status read after the findMissing sweep'
  const read = await readPersonaOwnRowStatus(key, { site: logPrefix, what, ref })
  if (read.kind === OWN_ROW_STATUS_SKIPPED) return FIND_MISSING_REFUSED
  // the read latched P (logged there): no further call.
  if (read.kind === OWN_ROW_STATUS_LATCHED) return FIND_MISSING_LATCHED
  // P latched elsewhere while the read was awaited: no resume,
  // escalation or notice follows, whatever the read gave.
  if (latchedAfterOwnRowRead(key, logPrefix, what, ref)) return FIND_MISSING_LATCHED
  switch (read.kind) {
    case OWN_ROW_STATUS_STATE:
      return read.state
    case OWN_ROW_STATUS_ABSENT:
      console.error(`[slack] ${logPrefix}: reading the row of ${ref} after the findMissing sweep failed: ${ERR_SPAWN_NOT_FOUND_NAME}`)
      return undefined
    case OWN_ROW_STATUS_REFUSED:
      console.error(`[slack] ${logPrefix}: reading the row of ${ref} after the findMissing sweep failed: ${describeAdFailureForLog(read.error)}`)
      return undefined
  }
}

/**
 * The UNAVAILABLE retry timer's row read: one read
 * of persona `key`'s row (`cscb_<key>`) through the shared own-row `status`
 * read (`readPersonaOwnRowStatus`), with no findMissing sweep before it and
 * no other call. Answers the row's `state` as agent-director reports it
 * (`pending`, `waiting`, `ended`, `missing` …), or
 * `UNAVAILABLE_RETRY_ROW_ABSENT` when there is no row (`ErrSpawnNotFound`,
 * recognised by class). On a `pending` row it also answers the launch start
 * the result shows (`launchStartedAt`, raw, `pendingLaunchStartOf`; absent
 * when not shown, and never answered for another state). A read that
 * latched the persona answers the state as the latch recorded it: an
 * UNUSABLE NAME answer as `unreadable`, which counts as
 * live, and its own row reading `pending` with no launch start as `pending`, so a configured persona's own such row never
 * reaches the pending-only retry as a row still to wait on (it latched
 * first; a row under an unconfigured key latches nothing and still does).
 * The latch's hold has stopped the persona's timer, and the retry
 * action asks the latched query right after this read and stops with the
 * latch's stop reason, handing nothing to the restart path. Every other
 * error is thrown to the caller; inside a recovery attempt for the persona
 * the wrapper has already reported it, so a `status` error arms the
 * persona's retry timer. Logs nothing of its own.
 */
export async function readPersonaRowState(key: string): Promise<UnavailableRetryRowRead> {
  // P's own row through the shared own-row `status` read.
  const read = await readPersonaOwnRowStatus(key, RETRY_ROW_READ_SITE)
  if (read.kind === OWN_ROW_STATUS_SKIPPED) return { skipped: true }
  switch (read.kind) {
    case OWN_ROW_STATUS_STATE:
      return read.launchStartedAt === undefined ? { state: read.state } : { state: read.state, launchStartedAt: read.launchStartedAt }
    case OWN_ROW_STATUS_ABSENT:
      return { state: UNAVAILABLE_RETRY_ROW_ABSENT }
    case OWN_ROW_STATUS_LATCHED:
      // the read latched P; the latch's hold
      // has stopped the timer, and the retry asks the latch next and stops.
      return { state: describeLatchRowState(read.rowState) }
    case OWN_ROW_STATUS_REFUSED:
      throw read.error
  }
}

/**
 * the restart path's check of a persona whose row reads `state`
 * (`ask_user` or `check_permission`) and whose one-line `read-pane` answered
 * a pane or was taken as alive (UNAVAILABLE, CONFIG or UNCLASSIFIED; the
 * reconnect adapter's `promptRowReconnectVerdict` in `server.ts`, which
 * types nothing into such a row). Notes one more deferral
 * in the persona's run on the row (`promptRowDeferredSince`). Once the run
 * has lasted
 * `PROMPT_ROW_SWEEP_AFTER_MS`, it runs the memoized findMissing sweep and
 * reads the row again: on `ended` or `missing` it logs what was read
 * (`promptRowSweepFinishedLine`), ends the run and returns `escalate`, and
 * the adapter answers escalate-dead with the cause `row-read-finished`, a
 * row read and not dead evidence: the restart
 * path's re-probe decides, and no kill follows from it. A refused sweep
 * returns `refused`: the row is not read, and the adapter
 * answers `transient`, so the restart run kills and launches nothing and
 * raises no notice. A persona latched once the sweep is done (
 * `reconcileAndReadRowState` answers `FIND_MISSING_LATCHED`) gets no
 * row read and is never escalated: `latched`, and the adapter answers
 * `transient` with no notice, since the persona is held and
 * its latch's own notice already tells the human. Otherwise
 * `defer`: the adapter defers the row and raises its notice, as before.
 * Never throws.
 */
export async function checkPromptRowDeferral(key: string, state: string): Promise<'escalate' | 'defer' | 'refused' | 'latched'> {
  const heldMs = noteDeferralRun(promptRowDeferredSince, key)
  if (heldMs < PROMPT_ROW_SWEEP_AFTER_MS) return 'defer'
  const ref = keyRef(key)
  const after = await reconcileAndReadRowState(key, 'reconnectSession: prompt row', ref)
  if (after === FIND_MISSING_REFUSED) return 'refused'
  // a persona latched after the sweep is never escalated, and
  // gets no not-connected notice.
  if (after === FIND_MISSING_LATCHED) return 'latched'
  if (!isDeadRowState(after)) return 'defer'
  endPromptRowDeferral(key)
  console.error(promptRowSweepFinishedLine(ref, state, heldMs, after))
  return 'escalate'
}

/**
 * `checkPromptRowDeferral`'s line when persona `ref`'s row, read `state` for
 * `heldMs` of deferrals, reads `after` (`ended` or `missing`) after the
 * findMissing sweep: it says what was read, a row read and not dead
 * evidence (cause `row-read-finished`), and that the
 * restart path's re-probe decides. Exported for tests.
 *
 * @internal
 */
export function promptRowSweepFinishedLine(ref: string, state: string, heldMs: number, after: string): string {
  return `[slack] reconnectSession: ${ref} has read ${state} for ${describeWaitSpan(heldMs)} of deferrals, and after a findMissing sweep its row reads ${after} — not deferring; escalating (escalate-dead), the restart path's re-probe decides (${describeDeadEvidence(carriedDeadEvidenceOf(DEAD_SESSION_CAUSE_ROW_READ_FINISHED))})`
}

/**
 * the collision ladder's action for persona
 * `persona`'s row read `state` (`ask_user` or `check_permission`)
 * "ladder action" column. Nothing is ever typed into such a
 * row. Its session may be gone, though: a session that dies under a
 * prompt keeps its row in that state until a findMissing sweep reaps it. So
 * the ladder makes one `read-pane` of the persona's own row through the
 * shared reader (`readPersonaOwnPane`: `PROBE_PANE_READ_LINES`, the
 * collision `get`'s state as the recorded state), with no tmux call, mapped:
 * - a pane → no action (`no-op`), as before; the health check's restart path
 *   reports the prompt if the persona stays disconnected. The pane may be a
 * single leftover's, so it is no proof that the
 *   worker's own session is there, and nothing is typed on it. The backstop
 *   is the later reconnect's `send-keys` (`reconnectMcpWithCause`), made
 *   only once the row reads `waiting`, or shows a `working` row stale: on a
 *   live row that is not `pending` it answers CONFLICT "not this launch's
 *   session" when a leftover holds the persona's session, and then nothing
 * is typed, P latches with its CONFLICT notice posted
 * once, and the refused `send-keys` is never retried;
 * - GONE (`ErrTmuxCaptureFailed`: agent-director found no pane of the row's
 *   launch), or the row absent (`ErrSpawnNotFound`, which takes the GONE
 * column) → the memoized findMissing sweep, then the row is
 *   read again: `ended` or `missing` is recovered through
 *   `resumeOrFreshSpawn`, with that re-read as the state last read (a
 *   finished row, so any replacement there is a reuse spawn of the same id,
 *), whose resume or spawn decides what holds the
 *   persona's name; for a retired key it is a reuse spawn and never a
 * `resume`, whose success answers `fresh-retired`
 * and sets the mark. The route's line (`deadSessionRouteLine`) names its
 *   cause: after a GONE `prompt-row-ladder-gone`, dead evidence; after an
 * absent row `row-absent`, a row read and not dead evidence. Dead evidence covers one life: the re-read found the row
 *   finished, so the GONE and any verdict the restart path carried in are
 *   void for the rest of the attempt (`resumeOrFreshSpawn` takes the path as
 *   holding none, one line per voided piece), and a live row a later read
 * finds is a launch that evidence never saw.
 *   Anything else (or a failed read) is left as it is
 * (`no-op`), for the restart path to retry. A refused sweep reads nothing and answers `failed`: no resume or launch. A
 * persona latched before the sweep (`personaLatchedNow`),
 * or once it is done (`FIND_MISSING_LATCHED`, the re-read
 *   included), answers `latched`: no further call, no resume, kill, delete
 *   or launch;
 * - UNAVAILABLE (timeouts included), CONFIG (the wrapper raised the
 * `ad-config-malformed` outage) or UNCLASSIFIED → taken as alive: `no-op`, with one line naming the class;
 * - ENVIRONMENT (the wrapper raised the `tmux-unavailable` outage
 *) → `no-op`, with one line naming the class;
 * - an UNCLASSIFIED carrying the stop mark (`stopping`: the reader's
 * `ErrInvalidFlags` re-check decided that the server stops
 *) → a `failed` result marked `stopping`, as at the working-row
 *   wait: no post, no `spawn-failed` entry, nothing counted;
 * - CONFLICT or UNUSABLE NAME (the reader latched the persona with the
 * collision `get`'s state and logged its line), or
 *   a persona already latched, which the reader does not read → `latched`,
 *   nothing typed.
 * Each log line but the pane's `no-op` comes from an exported builder
 * (`promptRowLadderNoPaneLine`, `promptRowLadderAfterSweepLine`,
 * `promptRowLadderNoActionLine`, `promptRowLadderStoppingLine`,
 * `promptRowLadderLatchedLine`, `deadSessionRouteLine`).
 */
async function launchOnPromptRow(
  run: LadderRun,
  held: HeldReading,
  state: string,
): Promise<SpawnPersonaResult> {
  const { persona, config, ref } = run
  const { key } = persona
  const read = await readPersonaOwnPane(key, {
    nLines: PROBE_PANE_READ_LINES,
    // the collision `get` is the path's last read.
    lastRead: latchRowStateRead(state),
    site: PROMPT_ROW_LADDER_PANE_READ_SITE,
  })
  switch (read.kind) {
    case 'skipped': return { key, action: 'deferred' }
    case PANE_READ_PANE:
      console.error(`[slack] spawnForPersona: no action — state=${state} for ${ref}`)
      return { key, action: 'no-op' }
    case PANE_READ_LATCHED:
      console.error(promptRowLadderLatchedLine(ref, state))
      return { key, action: 'latched' }
    case PANE_READ_UNCLASSIFIED:
      if (read.stopping === true) {
        console.error(promptRowLadderStoppingLine(ref, state, read))
        return { key, action: 'failed', stopping: true }
      }
      console.error(promptRowLadderNoActionLine(ref, state, read))
      return { key, action: 'no-op' }
    case PANE_READ_UNAVAILABLE:
    case PANE_READ_CONFIG:
    case PANE_READ_ENVIRONMENT:
      console.error(promptRowLadderNoActionLine(ref, state, read))
      return { key, action: 'no-op' }
    case PANE_READ_GONE:
    case PANE_READ_ABSENT:
      break
  }
  console.error(promptRowLadderNoPaneLine(ref, state, read))
  // latched elsewhere while the read was awaited → no sweep.
  if (personaLatchedNow(key)) {
    console.error(promptRowLadderLatchedLine(ref, state))
    return { key, action: 'latched' }
  }
  // the sweep's post-run `get` of the row, when it made one, may belong to a
  // run this path joined: its Full Row is ordered against `held` below.
  const sweepRead: { observation?: OwnRowObservation } = {}
  const after = await reconcileAndReadRowState(key, 'spawnForPersona: prompt row', ref, (observation) => {
    sweepRead.observation = observation
  })
  if (after === FIND_MISSING_REFUSED) return { key, action: 'failed' }
  // a persona latched after the sweep gets no further call.
  if (after === FIND_MISSING_LATCHED) return { key, action: 'latched' }
  if (isDeadRowState(after)) {
    // the decision compares the newest Full Row: the sweep's, only when proven
    // newer than `held`; an older or alike one leaves `held` deciding; one that
    // overlapped it and differs lets neither decide: the existing `deferred`
    // answer, uncounted, nothing armed or logged, no resume or replacement.
    const evidence = foldRowReading(held, sweepRead.observation?.reading, persona)
    if (evidence.unordered !== undefined || evidence.reading === undefined) return { key, action: 'deferred' }
    // a GONE read is dead evidence
    // (`prompt-row-ladder-gone`); an absent row is a row read (`row-absent`)
    // and is not.
    const own = carriedDeadEvidenceOf(read.kind === PANE_READ_GONE ? DEAD_SESSION_CAUSE_PROMPT_ROW_LADDER_GONE : DEAD_SESSION_CAUSE_ROW_ABSENT)
    // the re-read after the sweep is the path's last read.
    const lastRead = latchRowStateRead(after)
    // that re-read found the row finished, which voids the
    // path's dead evidence, its own GONE and any carried verdict alike
    // (`resumeOrFreshSpawn`'s gate); the route's line says so.
    console.error(deadSessionRouteLine(ref, state, own, run.carriedDeadEvidence, deadEvidenceVoidingRead(DEAD_EVIDENCE_READ_BY_PROMPT_ROW_REREAD, lastRead)))
    return resumeOrFreshSpawn(run, { ...evidence, reading: evidence.reading }, {
      lastRead,
      lastReadBy: DEAD_EVIDENCE_READ_BY_PROMPT_ROW_REREAD,
      deadEvidence: heldDeadEvidence(own, run.carriedDeadEvidence),
    })
  }
  const next = config.session_restart_delay === 0
    ? 'session_restart_delay is 0, so nothing retries it before the next server start'
    : "the health check's restart retries it"
  console.error(promptRowLadderAfterSweepLine(ref, read, after, next))
  return { key, action: 'no-op' }
}

/** The site label of the ladder's prompt-row read, the head of the shared reader's latch line. */
const PROMPT_ROW_LADDER_PANE_READ_SITE = 'spawnForPersona: prompt row'

/**
 * `launchOnPromptRow`'s line when persona `ref`'s row reads `state` and its
 * one-line `read-pane` answered GONE or found the row absent; `read` is that failure. Exported for tests.
 *
 * @internal
 */
export function promptRowLadderNoPaneLine(ref: string, state: string, read: PaneReadFailure): string {
  return `[slack] spawnForPersona: ${ref} reads ${state} but ${promptRowLadderNoPaneFinding(read)}: ${read.description} — reconciling its row before deciding (${paneReadClassNote(read)})`
}

/**
 * What the prompt-row ladder's pane read found, shared by
 * `promptRowLadderNoPaneLine` and `promptRowLadderAfterSweepLine` so the two
 * cannot drift: an absent row (`ErrSpawnNotFound`) is a row read, not a GONE
 * and its line says so.
 */
function promptRowLadderNoPaneFinding(read: Pick<PaneReadFailure, 'kind'>): string {
  return read.kind === PANE_READ_ABSENT
    ? 'its agent-director row was absent at the pane read'
    : "agent-director's read-pane found no pane of its launch"
}

/**
 * `launchOnPromptRow`'s line when, after a GONE or absent read (`read`) and
 * the findMissing sweep, persona `ref`'s row could not be read (`after`
 * undefined) or still reads `after`, a state that is not `ended` or
 * `missing`: no action; `next` says what retries it. Exported for tests.
 *
 * @internal
 */
export function promptRowLadderAfterSweepLine(
  ref: string,
  read: Pick<PaneReadFailure, 'kind'>,
  after: string | undefined,
  next: string,
): string {
  return `[slack] spawnForPersona: ${ref}: ${promptRowLadderNoPaneFinding(read)}, but its row ${after === undefined ? 'could not be read' : `still reads ${after}`} after the findMissing sweep — no action; ${next}`
}

/**
 * `launchOnPromptRow`'s line when persona `ref`'s row reads `state` and its
 * one-line `read-pane` answered UNAVAILABLE, CONFIG or UNCLASSIFIED (taken
 * as alive) or ENVIRONMENT (tmux is not available): no action; `read` is that failure. Exported for
 * tests.
 *
 * @internal
 */
export function promptRowLadderNoActionLine(ref: string, state: string, read: PaneReadFailure): string {
  const why = read.kind === PANE_READ_ENVIRONMENT
    ? 'tmux is not available'
    : 'taken as alive (no proof the session is gone)'
  return `[slack] spawnForPersona: ${ref} reads ${state} and reading its pane failed: ${read.description} — ${why}; no action (${paneReadClassNote(read)})`
}

/**
 * `launchOnPromptRow`'s line when persona `ref`'s row reads `state` and its
 * `read-pane` carried the stop mark of a version re-check that decided that
 * the server stops; `read` is that failure.
 * Exported for tests.
 *
 * @internal
 */
export function promptRowLadderStoppingLine(ref: string, state: string, read: PaneReadFailure): string {
  return `[slack] spawnForPersona: ${ref} reads ${state} and reading its pane failed: ${read.description} — the agent-director version re-check decided that the server stops; nothing more is called for it (${paneReadClassNote(read)})`
}

/**
 * `launchOnPromptRow`'s line when persona `ref`'s row reads `state` and the
 * persona is latched: the shared reader's CONFLICT or UNUSABLE NAME answer
 * latched it (the reader logged that line), it was already latched and was
 * not read, or it latched elsewhere while the read was awaited. Exported for tests.
 *
 * @internal
 */
export function promptRowLadderLatchedLine(ref: string, state: string): string {
  return `[slack] spawnForPersona: ${ref} reads ${state} and is latched — no action; nothing typed and nothing more is called for it`
}


export async function waitForWaitingAndReconnect(
  key: string,
  config: PersonaConfig,
  ref: string = keyRef(key),
): Promise<WaitReconnectOutcome> {
  return (await waitForWaitingAndReconnectWithCause(key, config, ref)).outcome
}

/**
 * `waitForWaitingAndReconnect`, also saying, for a `dead-session` outcome,
 * its cause (`WaitDeadSession`: the reconnect's, `row-absent` or
 * `row-read-finished` with the state read), and, for a
 * `transient` outcome, whether the persona is latched (`latched`: the wait's
 * reconnect latched it or found it latched) or the server
 * stops (`stopping`, a version re-check, the evidence read's
 * or the reconnect's, decided it). `lastRead` is the row state the wait's
 * last read gave, absent when none answered. `compared`, when given, is the
 * Full Row the caller's decision holds (the collision `get`'s) with its
 * span: each Full Row the wait reads (its sweeps' post-run `get`s, its
 * provenance inspections, its reconnect's) is taken in by
 * `foldRowReading`, and a `dead-session` end carries the newest one beyond
 * `compared`, or is marked `rowsUnordered` when readings overlapped and differ.
 */
export async function waitForWaitingAndReconnectWithCause(
  key: string,
  config: PersonaConfig,
  ref: string = keyRef(key),
  compared?: HeldRowEvidence,
  ownership: McpReconnectOwnership = captureMcpReconnectOwnership(key),
): Promise<WaitReconnectResult> {
  const wait: WorkingRowWait = { cancelled: cancelledLaunchWaits.has(key), wake: () => {}, reconnectOwnership: ownership }
  workingRowWaits.set(key, wait)
  try {
    const end = await waitForWorkingRow(key, config, ref, wait, compared)
    const lastRead = wait.lastRead === undefined ? {} : { lastRead: wait.lastRead }
    if (typeof end !== 'string') return { ...end, ...lastRead }
    if (end !== 'transient') return { outcome: end, ...lastRead }
    if (wait.stopping) return { outcome: end, stopping: true, ...lastRead }
    return {
      outcome: end,
      ...(wait.latched ? { latched: true } : {}),
      ...(wait.retryDisabled ? { retryDisabled: true } : {}),
      ...lastRead,
    }
  } finally {
    if (workingRowWaits.get(key) === wait) workingRowWaits.delete(key)
  }
}

/**
 * The wait's reconnect: `reconnectMcpWithCause` with
 * `lastRead`, the waiting row state the wait read just before, answering
 * its outcome unchanged, a
 * `dead-session` with the reconnect's cause through the wait's `deadEnd`
 * (which takes in the reconnect's own Full Row, when it read one), and noting
 * on `wait` a `transient` one's latch, stop or disabled retry.
 */
async function reconnectInWait(
  key: string,
  ref: string,
  wait: WorkingRowWait,
  lastRead: LatchRowState,
  deadEnd: WaitDeadEnd,
): Promise<WaitEnd> {
  const result = await reconnectMcpWithCause(key, lastRead, ref, { ownership: wait.reconnectOwnership })
  if (result.outcome === 'dead-session') {
    const end: WaitDeadSession = {
      outcome: 'dead-session',
      deadCause: result.deadCause,
      ...(result.finishedState === undefined ? {} : { finishedState: result.finishedState }),
    }
    return deadEnd(end, undefined, result.row === undefined || result.rowSpan === undefined ? undefined : { row: result.row, span: result.rowSpan })
  }
  if (result.outcome === 'transient') {
    if (result.latched) wait.latched = true
    if (result.stopping) wait.stopping = true
    if (result.retryDisabled) wait.retryDisabled = true
  }
  return result.outcome
}

/**
 * The wait's answer after a refused findMissing sweep, which
 * logged its own refusal line: 'cancelled' for a wait its teardown cancelled
 * meanwhile (or 'latched' for a persona latched meanwhile), otherwise
 * 'transient': nothing typed, nothing counted. No status read, reconnect or
 * 'dead-session' verdict follows.
 */
function refusedWaitSweep(key: string, ref: string, wait: WorkingRowWait): 'cancelled' | typeof WAIT_OUTCOME_LATCHED | 'transient' {
  if (waitMustEnd(key, wait)) return endWait(ref, wait)
  return 'transient'
}

/**
 * How the wait ends `dead-session` (`waitForWorkingRow`'s `deadEnd`): `end`
 * with its cause, the end's own line (`line`, logged only when the end is
 * not unordered), a later Full Row the end's own reads returned (`later`,
 * the reconnect's), taken in first, and the span of the `status` read whose
 * finished or absent state the end reads (`stateSpan`).
 */
type WaitDeadEnd = (end: WaitDeadSession, line?: string, later?: OrderedRowReading, stateSpan?: RowReadSpan) => WaitDeadSession

/**
 * `waitForWaitingAndReconnect`'s body, with its cancellable `wait`.
 * Each `dead-session` end carries its cause (`WaitDeadSession`
 *).
 */
async function waitForWorkingRow(
  key: string,
  config: PersonaConfig,
  ref: string,
  wait: WorkingRowWait,
  compared?: HeldRowEvidence,
): Promise<WaitEnd> {
  const pollIntervalMs = config.agent_director_poll_interval_ms
  const waitStartedAt = _now()
  const deadline = waitStartedAt + _waitForWaitingTimeoutMs
  /** The class of the poll's last logged `status` error; undefined before the first. */
  let loggedStatusErrorClass: AdErrorClass | undefined
  // The Full Row evidence the wait holds: the caller's, then each Full Row a
  // `get` of the wait read (its sweeps' post-run `get`s, its provenance
  // inspections, its reconnect's), taken in as it arrives, since a joined
  // `get` may predate what the wait holds. Status reads stay state-only;
  // only their order points are kept, to order a carried row against them.
  const persona = config.personas.filter(isSupportedPersona).find(p => p.key === key)
  let evidence: HeldRowEvidence = compared ?? {}
  const takeIn = (reading: OrderedRowReading | undefined): void => {
    evidence = foldRowReading(evidence, reading, persona)
  }
  const sweepOpts: FindMissingSweepOptions = { onOwnRowRead: (observation) => takeIn(observation.reading) }
  // A `dead-session` end carries the newest Full Row beyond the caller's,
  // with the bound of every reading taken in when that is later. None may
  // decide, so the end is marked unordered, carries no row and logs no line
  // of its own, when readings overlapped and differ, or when the row it would
  // carry was read live and is not proven older than the finished or absent
  // state the end reads: a live row is never paired with a finished state.
  const deadEnd: WaitDeadEnd = (end, line, later, stateSpan) => {
    takeIn(later)
    const { reading } = evidence
    const carried = reading !== undefined && reading !== compared?.reading ? reading : undefined
    const liveAfterState = carried !== undefined && stateSpan !== undefined &&
      !isDeadRowState(carried.row.state) && carried.span.returned >= stateSpan.issued
    if (evidence.unordered !== undefined || liveAfterState) return { ...end, rowsUnordered: true }
    if (line !== undefined) console.error(line)
    const bound = evidenceBound(evidence)
    const shown = carried?.span.returned ?? (compared === undefined ? undefined : evidenceBound(compared))
    return {
      ...end,
      ...(carried === undefined ? {} : { row: carried.row, rowSpan: carried.span }),
      ...(bound !== undefined && shown !== undefined && bound > shown ? { readsReturnedBy: bound } : {}),
    }
  }
  // Each `status` read's span in the order of compared row reads (no `get`).
  const statusRead = async <T>(read: () => Promise<T>): Promise<{ readonly answer: T; readonly span: RowReadSpan }> => {
    const issued = nextRowReadOrder()
    const answer = await read()
    return { answer, span: { issued, returned: nextRowReadOrder() } }
  }


  // a bot killed mid-turn never fires SessionEnd, so its AD row freezes
  // at `working`. Without a reconcile, the poll below spins on `status` for the
  // full 10-minute window before the timeout branch's sweep + status finally
  // decides — the persona stays down that whole time. Run AD's per-row,
  // evidence-based findMissing sweep ONCE up front (agent-director plan,
  // degraded-mode guard removed, shipped ≥ 0.8.0). A genuinely-dead
  // row reconciles to `missing`, so the FIRST status poll below hits the
  // ended/missing branch and returns 'dead-session' directly in seconds (
  // process-keyed, no tmux probe); a genuinely-alive long-turn row is untouched
  // by the evidence-based sweep and keeps today's polling behavior (
  // long-turn guard preserved). Agent-director's findMissing verb is the
  // reconcile, and CSCB starts no tmux process (
  // docs/engineering-guide.md, "Layering: agent-director Owns tmux"), mirroring
  // resumeOrFreshSpawn's reconcileMissingFirst branch. On a findMissing
  // error, log and fall through to the existing poll loop (today's
  // behavior), except a refused sweep: nothing more is
  // called, and the wait answers 'transient'.
  if (waitMustEnd(key, wait)) return endWait(ref, wait)
  const upFrontSweep = await reconcileMissingSweep(key, 'waitForWaitingAndReconnect', ref, sweepOpts)
  if (upFrontSweep === FIND_MISSING_REFUSED) return refusedWaitSweep(key, ref, wait)
  // a persona latched once the sweep is done ends the wait.
  if (upFrontSweep === FIND_MISSING_LATCHED) return endWait(ref, wait)

  while (_now() < deadline) {
    if (waitMustEnd(key, wait)) return endWait(ref, wait)
    // P's own row through the shared own-row `status` read.
    const { answer: read, span: statusSpan } = await statusRead(() => readPersonaOwnRowStatus(key, { ...WORKING_WAIT_STATUS_SITE, ref }))
    if (read.kind === OWN_ROW_STATUS_SKIPPED) { wait.cancelled = true; return endWait(ref, wait) }
    // the read latched P (an UNUSABLE NAME
    // answer, recorded unreadable, or its own row reading `pending` with no
    // launch start, recorded `pending`): the wait ends `latched`, nothing
    // typed and no not-connected notice.
    if (read.kind === OWN_ROW_STATUS_LATCHED) {
      wait.lastRead = read.rowState
      return endWait(ref, wait)
    }
    let state: string
    if (read.kind === OWN_ROW_STATUS_STATE) {
      state = read.state
      wait.lastRead = latchRowStateRead(state)
    } else {
      if (waitMustEnd(key, wait)) return endWait(ref, wait)
      if (read.kind === OWN_ROW_STATUS_ABSENT) {
        // the row is absent (`ErrSpawnNotFound`): 'dead-session'
        // with no tmux probe; the recovery's spawn classifies any leftover
        // session. A row read, so not dead evidence: cause
        // `row-absent`.
        wait.lastRead = LATCH_ROW_STATE_NO_ROW
        return deadEnd({ outcome: 'dead-session', deadCause: DEAD_SESSION_CAUSE_ROW_ABSENT }, waitRowAbsentLine(ref), undefined, statusSpan)
      }
      // any other `status` error (UNAVAILABLE, ENVIRONMENT,
      // CONFIG, UNCLASSIFIED, `ErrSystemInstallDisappeared` included) is
      // transient: the wait goes on to its next poll, with no post and no
      // result of its own. The wrapper has raised the error's outage, armed
      // the retry timer and reported an UNCLASSIFIED episode. The wait's first failed read is logged, and again only
      // when the class changes.
      const errorClass = classifyAdError(read.error).errorClass
      if (errorClass !== loggedStatusErrorClass) {
        loggedStatusErrorClass = errorClass
        console.error(waitPollStatusErrorLine(ref, describeAdFailureForLog(read.error), errorClass))
      }
      await sleepUnlessCancelled(wait, pollIntervalMs)
      continue
    }
    if (waitMustEnd(key, wait)) return endWait(ref, wait)
    // status has no provenance; read the current row before any old-row action.
    // Its Full Row, when the inspection read one (this call's own or the
    // in-flight one it joined), is taken in like every other (`takeIn`),
    // since a joined `get` may predate what the wait holds.
    const upgrade = await inspectPersonaUpgrade(key, persona, true, (row, span) => takeIn({ row, span }))
    if (waitMustEnd(key, wait)) return endWait(ref, wait)
    if (upgrade === 'replacing') return 'transient'
    if (!AGENT_DIRECTOR_DEAD_STATES.has(state) && state !== 'pending') {
      const profile = runningAgentProfileOf(key)
      if (!profile || profile.recoversOwnMcpSession) return 'profile-skipped'
    }
    if (upgrade !== 'current' && !AGENT_DIRECTOR_DEAD_STATES.has(state)) {
      await sleepUnlessCancelled(wait, pollIntervalMs)
      continue
    }
    if (state === 'waiting') {
      return reconnectInWait(key, ref, wait, latchRowStateRead(state), deadEnd)
    }

    if (state === 'working') {
      await sleepUnlessCancelled(wait, pollIntervalMs)
      continue
    }

    // this branch keys on the row agent-director keeps for the claude
    // process. `ended` means SessionEnd fired; `missing` (after the up-front
    // reconcileMissingSweep) is agent-director's sweep verdict on the row.
    // Either way the wait returns 'dead-session' directly, with no tmux
    // probe, and the recovery's resume or spawn (resumeOrFreshSpawn) decides
    // what holds the persona's name: agent-director classifies any leftover
    // session. A row read, so not dead evidence: cause
    // `row-read-finished`, with the state read. Live transient states
    // (ask_user, check_permission, pending) fall through to 'not-reconnected'
    // below.
    if (state === 'ended' || state === 'missing') {
      // the newest Full Row the wait holds is carried; readings that
      // overlapped and differ let none decide (`deadEnd`): nothing typed,
      // nothing resumed or replaced, and no line of the wait's own.
      return deadEnd({ outcome: 'dead-session', deadCause: DEAD_SESSION_CAUSE_ROW_READ_FINISHED, finishedState: state }, waitRowFinishedLine(ref, state), undefined, statusSpan)
    }

    return reportWaitEndedDisconnected(key, config, waitEndedOnStateReport(ref, state))
  }

  // timed out — key on agent-director's row for the claude process.
  // The up-front sweep's 10s memo has long expired at the 10-minute
  // deadline, so run a FRESH reconcileMissingSweep (a real whole-store
  // findMissing) to reconcile a row frozen at `working`, then one status call.
  // - ended/missing → 'dead-session', cause `row-read-finished` with the
  // state read: a row read, not dead evidence.
  // - waiting → the turn ended at the deadline: reconnect.
  // - any other live state (working/ask_user/check_permission/pending) → a
  // process merely mid-long-turn is left alive, 'not-reconnected' (
  // the long-turn guard).
  // - ErrSpawnNotFound → the row is absent: 'dead-session', cause
  //   `row-absent`, with no tmux probe, as at the poll; the recovery's spawn
  // classifies any leftover session.
  // - any other status error → 'not-reconnected' through
  // reportWaitEndedDisconnected, never 'dead-session' or 'transient'; an UNUSABLE NAME answer, or the row reading `pending` with
  //   no launch start, latches the persona and ends the wait 'latched'
  // .
  // - a refused sweep → 'transient' with no status read.
  if (waitMustEnd(key, wait)) return endWait(ref, wait)
  const timeoutSweep = await reconcileMissingSweep(key, 'waitForWaitingAndReconnect: timeout', ref, sweepOpts)
  if (timeoutSweep === FIND_MISSING_REFUSED) return refusedWaitSweep(key, ref, wait)
  // a persona latched once the sweep is done ends the wait.
  if (timeoutSweep === FIND_MISSING_LATCHED) return endWait(ref, wait)
  if (waitMustEnd(key, wait)) return endWait(ref, wait)
  // P's own row through the shared own-row `status` read.
  const { answer: timeoutRead, span: timeoutSpan } = await statusRead(() => readPersonaOwnRowStatus(key, {
    site: 'waitForWaitingAndReconnect: timeout',
    what: 'status read',
    ref,
  }))
  // the read latched P (an UNUSABLE NAME
  // answer, recorded unreadable, or its own row reading `pending` with no
  // launch start, recorded `pending`): the wait ends
  // `latched`, nothing typed, never 'dead-session'.
  if (timeoutRead.kind === OWN_ROW_STATUS_SKIPPED) { wait.cancelled = true; return endWait(ref, wait) }
  if (timeoutRead.kind === OWN_ROW_STATUS_LATCHED) {
    wait.lastRead = timeoutRead.rowState
    return endWait(ref, wait)
  }
  if (timeoutRead.kind !== OWN_ROW_STATUS_STATE) {
    if (waitMustEnd(key, wait)) return endWait(ref, wait)
    if (timeoutRead.kind === OWN_ROW_STATUS_ABSENT) {
      // the row is absent: 'dead-session' with no tmux probe,
      // as at the poll; cause `row-absent`, not dead evidence.
      wait.lastRead = LATCH_ROW_STATE_NO_ROW
      return deadEnd({ outcome: 'dead-session', deadCause: DEAD_SESSION_CAUSE_ROW_ABSENT }, waitRowAbsentLine(ref, _waitForWaitingTimeoutMs), undefined, timeoutSpan)
    }
    // any other `status` error (`ErrSystemInstallDisappeared`
    // included) ends the wait 'not-reconnected', never 'dead-session' or
    // 'transient'; the wrapper has raised its outage and armed the retry timer.
    const err = timeoutRead.error
    return reportWaitEndedDisconnected(
      key,
      config,
      waitTimedOutUnreadReport(ref, _waitForWaitingTimeoutMs, describeAgentDirectorFailure(err), classifyAdError(err).errorClass),
    )
  }
  const timeoutState = timeoutRead.state
  wait.lastRead = latchRowStateRead(timeoutState)
  if (waitMustEnd(key, wait)) return endWait(ref, wait)

  if (timeoutState === 'ended' || timeoutState === 'missing') {
    return deadEnd(
      { outcome: 'dead-session', deadCause: DEAD_SESSION_CAUSE_ROW_READ_FINISHED, finishedState: timeoutState },
      waitRowFinishedLine(ref, timeoutState, _waitForWaitingTimeoutMs),
      undefined,
      timeoutSpan,
    )
  }
  // the row settled at the deadline — reconnect, as the loop would have.
  if (timeoutState === 'waiting') return reconnectInWait(key, ref, wait, latchRowStateRead(timeoutState), deadEnd)

  return reportWaitEndedDisconnected(
    key,
    config,
    waitTimedOutLiveReport(ref, _waitForWaitingTimeoutMs, timeoutState),
  )
}

// ---------------------------------------------------------------------------
// spawnForPersona — collision-then-act dispatcher
// ---------------------------------------------------------------------------


export const SPAWN_ACTION_FRESH_RETIRED = 'fresh-retired'

/**
 * The launch result action of a launch handed to the persona's retry timer
 * a launch whose last agent-director error armed the timer
 * (UNAVAILABLE, a launch timeout included, ENVIRONMENT, CONFIG or
 * UNCLASSIFIED, or a read error), a reuse's second
 * `ErrInstanceIdCollision`lost race, or the ladder's
 * `transient` reconnect for a persona that is not latched. A launch result, not the bring-up controller's `retrying`
 * outcome (`PersonaBringUpOutcome`), which holds a persona before its launch
 * and is counted under `not brought up`.
 */
/** A reconnect deferred by is owned by its per-persona deferred-reconnect timer. */
export const SPAWN_ACTION_RETRYING = 'retrying'

/** This reconnect attempt has no automatic retry owner; another recovery policy may own the persona. */
export const SPAWN_ACTION_RECONNECT_DISABLED = 'reconnect-disabled'
export const SPAWN_ACTION_PROFILE_SKIPPED = 'profile-skipped'

/** `sequence-waiting` held back by a live-row sequence. */
export const SEQUENCE_WAITING_CAUSE_LIVE_ROW_SEQUENCE = 'live-row-sequence'
/** `sequence-waiting` held back by an old-life hold or its wait. */
export const SEQUENCE_WAITING_CAUSE_OLD_LIFE_HOLD = 'old-life-hold'

/** What a `sequence-waiting` result was held back by. */
export type SequenceWaitingCause = typeof SEQUENCE_WAITING_CAUSE_LIVE_ROW_SEQUENCE | typeof SEQUENCE_WAITING_CAUSE_OLD_LIFE_HOLD

export interface SpawnPersonaResult {
  /** Persona key. */
  key: string
  action:
    | 'spawned'
    /**
     * a reuse spawn for a retired key succeeded and
     * its "new life has begun" mark is set (`SPAWN_ACTION_FRESH_RETIRED`).
     * A success, read as `spawned` is.
     */
    | typeof SPAWN_ACTION_FRESH_RETIRED
    | 'resumed'
    /** `/mcp reconnect` was typed into the persona's live session. */
    | 'reconnected'
    /**
     * the persona's row read `working`, and the wait for it to settle
     * ended with its session alive but nothing typed
     * (`waitForWaitingAndReconnect`'s `not-reconnected`; the wait logged what
     * happens next), or its teardown cancelled the wait (`cancelled`). Not a
     * failure: the session runs, so it is counted with the
     * succeeded personas and `launchSession` maps it to true, as it did when
     * this outcome was reported as `reconnected` (counting unchanged).
     */
    | 'not-reconnected'
    /**
     * A transient reconnect retired its automatic retry owner. Counted under
     * not reconnected at startup, but never as a launch success or failure.
     * `launchSession` answers 'skipped', without arming a competing retry.
     */
    | typeof SPAWN_ACTION_RECONNECT_DISABLED
    | typeof SPAWN_ACTION_PROFILE_SKIPPED
    | 'no-op'
    | 'failed'
    | 'fresh-after-amnesia'
    | 'fresh-after-inconclusive-amnesia'
    /**
     * Not launched: the persona's claude_config_dir cannot be resolved to a
     * real path. No agent-director call was made and its row is
     * untouched; the bring-up controller holds the persona `retrying` until
     * the directory resolves. Not a failure: `launchSession` maps it to
     * `'skipped'`, so it counts toward no restart failure or cap.
     */
    | 'deferred'
    /**
     * the persona is latched. Either a spawn or
     * `resume` the collision ladder made answered CONFLICT, so the persona
     * latched (`conflictAt`); or a call or read of the ladder answered
     * UNUSABLE NAME (`unusableNameAt`); or a read of its own
     * row latched it; or it was already latched when the launch was asked
     * for, so no agent-director call was made at all. Not a failure:
     * never counted, no spawn-failure notice, no `spawn-failed` entry, and
     * nothing is killed, deleted or launched after it. `launchSession` maps
     * it to `'skipped'`, and the start pass counts it neither as
     * failed nor as succeeded.
     */
    | 'latched'
    /**
     * a live-row sequence runs for the persona
     * (`isLiveRowSequenceRunning`), so no other launch for it starts: no
     * agent-director call, no record
     * written, and nothing armed. Not a failure: `launchSession` maps it to
     * the uncounted `'refused'`, so a retry that meets it re-arms
     * the persona's retry timer, and the start pass counts it
     * neither as failed nor as succeeded.
     */
    | 'sequence-waiting'
    /**
     * the persona is held on `ErrInvalidFlags`. Either a reuse
     * spawn answered `ErrInvalidFlags` and the immediate version re-check
     * passed, could not run or was not running, so the persona was held
     * (`reuseSpawnFailedAt`); or it was already held when the launch was asked
     * for, so no agent-director call was made at all. Not a failure: never
     * counted, no spawn-failure notice, no `spawn-failed` entry, nothing
     * armed, and nothing is killed, deleted or launched after it.
     * `launchSession` maps it to `'skipped'` (the hold stops the
     * retry timer), and the start pass counts it neither as failed nor as
     * succeeded.
     */
    | 'held'
    /**
     * (`SPAWN_ACTION_RETRYING`): the launch was handed to the
     * persona's retry timer, which now owns it: the attempt's last
     * agent-director error armed the timer, a reuse collided
     * a second time, the `resume`'s `ErrSpawnNotResumable` ended in
     * a lost race, or the ladder's reconnect, or its launch wait,
     * was `transient` for a persona that is not latched (
     * `transientReconnectResult`). Not a failure: no spawn-failure notice, no
     * `spawn-failed` entry, nothing counted. `launchSession` answers the
     * uncounted `'refused'`, so a retry that meets it re-arms the timer
     * and the start pass counts it only in its `retrying` count.
     * Not the bring-up controller's `retrying` outcome
     * (`PersonaBringUpOutcome`), which is counted under `not brought up`.
     */
    | typeof SPAWN_ACTION_RETRYING
  /**
   * For `sequence-waiting`: what holds
   * the launch back, a live-row sequence (`SEQUENCE_WAITING_CAUSE_LIVE_ROW_SEQUENCE`)
   * or an old-life hold or its wait (`SEQUENCE_WAITING_CAUSE_OLD_LIFE_HOLD`),
   * which launches no one, so the persona's retry timer was armed at the
   * refusal. Either way `launchSession` answers the uncounted `'refused'`.
   * Set only for the old-life cause; absent means a live-row sequence.
   */
  sequenceWaitingCause?: SequenceWaitingCause
  /** For `deferred`: the claude_config_dir cause (`claude-config-dir` step). */
  deferredBy?: PersonaBringUpFailure
  /**
   * Set on a `failed` result only: a resume, or a pane read of the launch
   * wait's evidence read, answered `ErrInvalidFlags` and the
   * immediate version re-check decided the stop, so the server is stopping.
   * No spawn-failure notice was posted and no `spawn-failed` entry recorded;
   * `launchSession` answers `'skipped'`, which counts toward no failure or
   * cap.
   */
  stopping?: true
  /**
   * Set on a counted `failed` result only: the launch (a plain spawn, a
   * reuse or a `resume`) answered `ErrTmuxSessionCreate` and armed the
   * persona's retry timer at once in pending-only mode
   * (`launchFailureResult`, `armPendingOnlyAfterLaunchFailure`
   *), so the retry's read of the row
   * decides. The failure is still counted. The live-row sequence arms no
   * other cause of its own after such a final launch.
   */
  pendingOnlyArmed?: true
  /**
   * Set on a `failed` result only, where its error is handled by class: the
   * class is LAUNCH FAILURE (`ErrTmuxSessionCreate`) or DIRECTORY
   * (`ErrCwdNotFound`, `ErrCwdNotADirectory`), the classes and
   * count. Every launch's LAUNCH FAILURE sets it
   * (`launchFailureResult`: the plain spawn's, the reuse spawn's and the
   * `resume`'s failure handling); the reuse spawn sets it for DIRECTORY too,
   * and so do the live-row sequence's `resume` leg and a latch re-check's
   * plain spawn and `resume`. The live-row sequence's launch entry and a
   * latch re-check's retry count a failure only when it is set
   * (`countLaunchOutsideRestartWork`); the restart path counts any `failed`
   * result that is not stopping.
   */
  countedClass?: true
}

// ---------------------------------------------------------------------------
// Pre-launch claude_config_dir check
// ---------------------------------------------------------------------------

/**
 * Realpath and lstat overrides for resolving a persona's claude_config_dir on
 * the launch path: the pre-launch check, the spawn label and the ladder's
 * `config_dir` comparison. `undefined` means the real file system.
 */
let _configDirFs: Partial<StrictRealPathFs> | undefined

/** Test-only seam: resolve every persona's claude_config_dir on the launch path through `fs`. */
export function _setConfigDirFs(fs: Partial<StrictRealPathFs>): void {
  _configDirFs = fs
}

/** Test-only seam: restore the real file system for the claude_config_dir resolution. */
export function _resetConfigDirFs(): void {
  _configDirFs = undefined
}

/**
 * The launch path's check of a persona's claude_config_dir:
 * `checkPersonaConfigDir` against the spawn home and the file-system seam, so
 * the check, the spawn label and the ladder's comparison resolve the
 * directory the same way. Production also injects it into the bring-up
 * controller as its re-check. Never throws.
 */
export function checkLaunchConfigDir(persona: Persona): ConfigDirCheckResult {
  return checkPersonaConfigDir(persona, { home: spawnHomeDir(), fs: _configDirFs })
}

/**
 * Told when a launch finds a persona's claude_config_dir unresolvable; returns
 * whether it holds the persona (production: the bring-up controller's
 * `holdForConfigDir`, which logs the failure line once per episode and
 * re-checks on the persona's own timer).
 */
export type ConfigDirUnresolvableHook = (persona: Persona, failure: PersonaCheckFailure) => boolean

/**
 * The one hook installed by the server. With none installed
 * (unit tests, the integration driver), or when it does not hold the persona,
 * the failure line is logged here, on every attempt.
 */
let configDirUnresolvableHook: ConfigDirUnresolvableHook | undefined

/** Install (or, with undefined, remove) the unresolvable-claude_config_dir hook (production: `server.ts`). */
export function setConfigDirUnresolvableHook(hook: ConfigDirUnresolvableHook | undefined): void {
  configDirUnresolvableHook = hook
}

export function configDirHoldFailedLine(ref: string, settingKey: string, err: unknown): string {
  return `[slack] spawnForPersona: holding ${ref} for its ${settingKey} failed: ${describeThrownValue(err)}`
}

/** Hand an unresolvable claude_config_dir to the hook; log its line when nothing holds the persona. Never throws. */
function deferLaunchForConfigDir(persona: Persona, failure: PersonaCheckFailure): void {
  let held = false
  if (configDirUnresolvableHook) {
    try {
      held = configDirUnresolvableHook(persona, failure)
    } catch (err) {
      console.error(
        configDirHoldFailedLine(personaRef(persona), agentProfileFor(persona.agent).agentFolder.settingKey, err),
      )
    }
  }
  if (!held) console.error(failure.line)
}

/** The `deferred` result for a persona whose claude_config_dir cannot be resolved. */
function deferredResult(persona: Persona, failure: PersonaCheckFailure): SpawnPersonaResult {
  return { key: persona.key, action: 'deferred', deferredBy: { step: 'claude-config-dir', class: failure.class, cause: failure.cause } }
}

/**
 * Before a path that would touch the persona's instance ahead of its launch
 * (the restart module's kill adapter): check its claude_config_dir and, when
 * it cannot be resolved, hand it to the hook as a launch would and return
 * true, so the caller leaves the instance and its row alone. False when the
 * directory resolves. Makes no agent-director call.
 */
export function holdLaunchIfConfigDirUnresolvable(persona: Persona): boolean {
  return deferIfConfigDirUnresolvable(persona) !== undefined
}

/**
 * Check the persona's claude_config_dir; when it cannot be resolved, hand it
 * to the hook as a launch would and return the `deferred` result with its
 * cause (`deferredBy`), as the pre-launch check does. Undefined when the
 * directory resolves.
 */
function deferIfConfigDirUnresolvable(persona: Persona): SpawnPersonaResult | undefined {
  const check = checkLaunchConfigDir(persona)
  if (check.ok) return undefined
  deferLaunchForConfigDir(persona, check)
  return deferredResult(persona, check)
}

/**
 * Home directory the spawn path resolves an unset claude_config_dir against
 * (`<home>/.claude`) when computing the `config_dir` label. `undefined` means
 * the OS home, read at spawn time.
 */
let _spawnHomeDir: string | undefined

/** Test-only seam: resolve the spawn `config_dir` label against `home`. */
export function _setSpawnHomeDir(home: string): void {
  _spawnHomeDir = home
}

/** Test-only seam: restore the OS home for the spawn `config_dir` label. */
export function _resetSpawnHomeDir(): void {
  _spawnHomeDir = undefined
}

/**
 * Home directory for `config_dir` label values: the test seam's home when set,
 * else the OS home, read at call time. Used by the spawn labels and by every
 * row comparison, so both derive the label from the same home.
 */
function spawnHomeDir(): string {
  return _spawnHomeDir ?? homedir()
}

/** A payload carries one strictly resolved Agent Folder or its existing typed failure. */
export type SpawnParamsBuildResult =
  | { ok: true; params: SpawnParams }
  | Extract<ConfigDirCheckResult, { ok: false }>

/** Finalized after this call's prompt preparation; never cached across calls. */
export function buildSpawnParams(
  persona: Persona,
  config: PersonaConfig,
  preparation: LaunchPromptPreparation,
  checkedFolder?: ConfigDirCheckResult,
): SpawnParamsBuildResult {
  const home = spawnHomeDir()
  const folder = checkedFolder ?? checkPersonaConfigDir(persona, { home, fs: _configDirFs })
  if (!folder.ok) return folder
  const { key } = persona
  const profile = agentProfileFor(persona.agent)
  const overrides = profile.buildLaunchOverrides({
    key,
    mcpServerName: MCP_SERVER_NAME,
    mcpUrl: botMcpUrl(config),
    mcpConfigPath: config.mcp_config_path,
    personaPromptPath: personaPromptFilePath(promptStateDir(), key),
    personaPromptText: preparation.personaPromptText,
    lexicalAgentFolder: resolvePersonaAgentFolder(persona, home),
    replyToolAllowRule: REPLY_TOOL_ALLOW_RULE,
    freshSystemPrompt: config.fresh_system_prompt,
    model: persona.model,
    effort: persona.effort,
    disableAskUser: profile.readsDisableAskUserAtSpawn ? readAdDisableAskUser() : undefined,
    extraEnv: personaSpawnEnv({
      key,
      crontablePath: config.cron_table_path,
      agentFolder: profile.agentFolder,
      spawnEnvironment: profile.spawnEnvironment,
      configuredAgentFolder: persona[profile.agentFolder.settingKey],
      realAgentFolder: folder.realPath,
    }),
  })
  const { extraStartLabels, ...launchOverrides } = overrides
  return { ok: true, params: {
    agent: profile.agent,
    template: profile.templateName,
    cwd: persona.working_directory,
    instance_id: personaInstanceId(key),
    relay_mode: 'on',
    tmux_session_name: personaTmuxSessionName(key),
    label: [
      SERVICE_LABEL,
      'tag_prompt=1', // every plain and reuse spawn.
      REPLY_TOOL_PREALLOWED_LABEL,
      `${PERSONA_LABEL_PREFIX}${key}`,
      `${CONFIG_DIR_LABEL_PREFIX}${configDirLabelValue(folder.realPath, home)}`,
      ...startValueLabels(persona),
      ...extraStartLabels,
    ],
    ...launchOverrides,
  } }
}

/** Internal handoff to the directory defer/hold path, never an AD error. */
class LaunchConfigDirPreparationError extends Error {
  constructor(readonly persona: Persona, readonly failure: Extract<ConfigDirCheckResult, { ok: false }>) {
    super('launch-agent-folder-unresolvable')
  }
}

function spawnPreparedPersona(
  client: Client,
  persona: Persona,
  config: PersonaConfig,
  preparation: LaunchPromptPreparation,
  checkedFolder: ConfigDirCheckResult | undefined,
  reuse = false,
): Promise<SpawnResult> {
  const built = buildSpawnParams(persona, config, preparation, checkedFolder)
  if (!built.ok) throw new LaunchConfigDirPreparationError(persona, built)
  return client.spawn(reuse ? { ...built.params, reuse_finished: true } : built.params)
}

/**
 * A kill made inside a launch or recovery attempt for the persona (the
 * live-row sequence's kills, the restart path's kill).
 */
const KILL_CONTEXT_ATTEMPT = 'attempt'
/** A persona teardown's kill: no launch or recovery attempt; it arms nothing (hatch A3). */
export const KILL_CONTEXT_TEARDOWN = 'teardown'

/** The context of a `killPersonaInstance` call. */
export type KillContext = typeof KILL_CONTEXT_ATTEMPT | typeof KILL_CONTEXT_TEARDOWN

/** Options of `killPersonaInstance`. `context` is required, so no caller takes either form by omission. */
export interface KillPersonaInstanceOptions {
  /**
   * `KILL_CONTEXT_ATTEMPT`: the kill is made inside a launch or recovery
   * attempt for the persona. The wrapper reports its error as for any call in
   * the attempt (an UNAVAILABLE, ENVIRONMENT, CONFIG or
   * UNCLASSIFIED answer arms the persona's retry timer), and a class the kill
   * has no row for (`unlistedClass`: a STATE name other than
   * `ErrSpawnNotFound`, `ErrInvalidFlags` after its re-check included, LAUNCH
   * FAILURE, DIRECTORY) takes UNCLASSIFIED row through the outage
   * state's site entry (`reportUnclassifiedAtSite`): it arms the retry timer
   * with the UNCLASSIFIED cause and feeds the persona's unclassified-error
   * episode, and is never counted.
   *
   * `KILL_CONTEXT_TEARDOWN`: the persona teardown's kill, which is no launch
   * or recovery attempt (design A3): it arms no retry timer,
   * starts no `tmux-unresponsive` condition, reports nothing to the
   * unclassified-error episode, and raises the `tmux-unavailable` or
   * `ad-config-malformed` outage for an ENVIRONMENT or CONFIG answer only
   * when the persona is in the applied configuration (the installed
   * configured-persona query).
   */
  readonly context: KillContext
  /**
   * True when the caller kills a row it read in a live state (
   * glossary: only such a kill is tmux-touching): the live-row sequence's
   * kills. Absent or false otherwise (the persona teardown did not read the
   * row; the restart path kills only after a `dead` reading).
   */
  readonly rowReadLive?: boolean
  /**
   * `KILL_CONTEXT_ATTEMPT` only: true for one try of a bounded kill retry
   * (`retryPersonaKill`): the wrapper does not report an
   * UNAVAILABLE answer (`OutageDetectionOptions.deferUnavailableReport`), so
   * no try but the one whose outcome stands arms the retry timer or starts
   * the `tmux-unresponsive` condition. Ignored for `KILL_CONTEXT_TEARDOWN`.
   */
  readonly deferUnavailableReport?: boolean
}

/**
 * Kill persona `key`'s instance (`cscb_<key>`): one checked kill
 * (`checkedKill`, `src/checked-kill.ts`) through
 * `withOutageDetection`, which raises or clears the key's outage flags as
 * `options.context` says (`KillPersonaInstanceOptions`). Answers the kill's
 * outcome, `kill_sent` included: a success (any `kill_sent`,
 * `ErrSpawnNotFound`, or GONE) or a non-success with its class and the
 * thrown value. An `ErrInvalidFlags` gets exactly one immediate version
 * re-check first, in either context (`recheckKillOnInvalidFlags`
 *), its answer kind kept in the outcome; when it decides
 * that the server stops (`killOutcomeStopsServer`), nothing is reported and
 * the caller does nothing more. In `KILL_CONTEXT_ATTEMPT`
 * an outcome of a class the kill has no row for is then reported as
 * UNCLASSIFIED (`reportUnlistedKillOutcome`). With
 * `options.deferUnavailableReport` (one try of `retryPersonaKill`) an
 * UNAVAILABLE answer is not reported here. Never throws or rejects, and
 * never retries. Logs nothing, records no startup error, raises no notice of
 * its own and latches nothing: each caller acts on the outcome by its own
 * context. Its callers, one call per try of a bounded retry: the persona
 * teardown's kill (`killPersonaInstanceForTeardown`, `KILL_CONTEXT_TEARDOWN`
 * ) and the live-row sequence's kills and the restart path's
 * kill (`retryPersonaKill`, `KILL_CONTEXT_ATTEMPT`). The collision ladder
 * makes no kill.
 */
export async function killPersonaInstance(key: string, options: KillPersonaInstanceOptions): Promise<KillOutcome> {
  if (options.context !== KILL_CONTEXT_TEARDOWN && !personaEligibleNow(key)) return checkedKill(personaInstanceId(key), async () => { throw new PersonaEligibilityChanged() })
  const call = adKillCall(options.rowReadLive === true)
  const inAttempt = options.context === KILL_CONTEXT_ATTEMPT
  const wrapperOptions = inAttempt
    ? options.deferUnavailableReport === true
      ? { deferUnavailableReport: true }
      : undefined
    : { oldLife: true as const, armsNothing: { personaConfigured: () => configuredReadingOf(key).configured } }
  const killed = await checkedKill(personaInstanceId(key), (params) =>
    withOutageDetection(key, undefined, call, (client) => client.kill(params), wrapperOptions),
  )
  const outcome = await recheckKillOnInvalidFlags(killed)
  if (inAttempt && personaEligibleNow(key)) reportUnlistedKillOutcome(key, outcome, call)
  return outcome
}

/**
 * The `ErrInvalidFlags` step at a kill: every kill
 * site gives `ErrInvalidFlags` no meaning, so a non-success whose thrown
 * value is an `ErrInvalidFlags` (by class) gets exactly one immediate version
 * re-check (`classifyWithInvalidFlagsRecheck`; a stop it decides ends the
 * process as the re-check defines) and is answered with the re-check's
 * answer kind as its `recheck`; it stays UNCLASSIFIED. Every other outcome is
 * answered as it is, with no re-check. Never throws or rejects.
 */
async function recheckKillOnInvalidFlags(outcome: KillOutcome): Promise<KillOutcome> {
  if (outcome.kind !== KILL_OUTCOME_NOT_KILLED || outcome.errorClass === AD_ERROR_CLASS_UNAVAILABLE) return outcome
  if (!isInvalidFlagsError(outcome.error)) return outcome
  const step = await classifyWithInvalidFlagsRecheck(outcome.error)
  return { ...outcome, recheck: step.recheck.kind }
}

/**
 * Inside a launch or recovery attempt for persona `key`: an outcome of a
 * class the kill has no row for (`unlistedClass`: a STATE name other than
 * `ErrSpawnNotFound`, LAUNCH FAILURE, DIRECTORY),
 * which the wrapper did not take as UNCLASSIFIED, is reported as an
 * UNCLASSIFIED outcome through the outage state's site entry
 * (`reportUnclassifiedAtSite`, with its UNCLASSIFIED classification,
 * `unclassifiedClassificationOf`): the persona's retry timer is armed with
 * the UNCLASSIFIED cause (the attempt records it, so a launch it ends is
 * refused and never counted) and its unclassified-error episode is fed
 * An `ErrInvalidFlags` whose re-check decided that
 * the server stops is not reported. Every other outcome,
 * a by-name UNCLASSIFIED one included (the wrapper reported it), reports
 * nothing. Never throws.
 */
function reportUnlistedKillOutcome(key: string, outcome: KillOutcome, call: AdKillCall): void {
  try {
    if (outcome.kind !== KILL_OUTCOME_NOT_KILLED || outcome.errorClass === AD_ERROR_CLASS_UNAVAILABLE) return
    if (outcome.unlistedClass === undefined || killOutcomeStopsServer(outcome)) return
    reportUnclassifiedAtSite(key, outcome.error, call, unclassifiedClassificationOf(outcome.error))
  } catch {
    /* a failing report changes nothing about the kill's own outcome */
  }
}

// ---------------------------------------------------------------------------
// The bounded retry of a persona's kill
// ---------------------------------------------------------------------------

/**
 * What the server tells a persona's kill retry:
 * whether the persona is up (serving, its bring-up `up`, its key applied;
 * false once it is torn down or not up) and whether the server is shutting
 * down. Production installs one in `main()`. The latch is asked separately
 * (`personaLatchedNow`).
 */
export interface PersonaKillKeepGoingQuery {
  isPersonaUp(key: string): boolean
  isShuttingDown(): boolean
}

let personaKillKeepGoingQuery: PersonaKillKeepGoingQuery | undefined

/** Install (or, with `undefined`, remove) the persona kill retry's keep-going query. */
export function setPersonaKillKeepGoingQuery(query: PersonaKillKeepGoingQuery | undefined): void {
  personaKillKeepGoingQuery = query
}

/**
 * The keep-going check of persona `key`'s kill retry: false once the
 * persona is latched (`personaLatchedNow`), or, with a query
 * installed, once the server is shutting down or the persona is not up (a
 * query that throws counts as false). With no query installed, only the
 * latch is asked. Never throws.
 */
function personaKillKeepsGoing(key: string): boolean {
  if (!personaEligibleNow(key)) return false
  if (personaLatchedNow(key)) return false
  const query = personaKillKeepGoingQuery
  if (query === undefined) return true
  try {
    return query.isShuttingDown() !== true && query.isPersonaUp(key) === true
  } catch {
    return false
  }
}

/** The stop cause of a persona's kill retry when the server's keep-going query cannot tell which one answered false. */
export const PERSONA_KILL_STOP_CAUSE_GENERIC =
  'its keep-going check answered false: the persona is torn down or not up, or the server is shutting down'

/** The stop cause of a persona's kill retry when the server's keep-going query says the server is shutting down. */
export const PERSONA_KILL_STOP_CAUSE_SHUTDOWN = 'its keep-going check answered false: the server is shutting down'

/** The stop cause of a persona's kill retry when the server's keep-going query says the persona is not up. */
export const PERSONA_KILL_STOP_CAUSE_NOT_UP = 'its keep-going check answered false: the persona is torn down or not up'

/** The stop cause of a persona's kill retry whose last outcome's version re-check decided that the server stops. */
export const PERSONA_KILL_STOP_CAUSE_RECHECK = "the last outcome's version re-check stops the server"

/**
 * Why persona `key`'s kill retry was stopped, as far as the server's
 * keep-going query tells now (the stop's cause): the server
 * is shutting down, or the persona is not up (torn down, or no longer
 * serving); otherwise, a query that throws, or none installed, the generic
 * cause (`PERSONA_KILL_STOP_CAUSE_GENERIC`). Read when the alert is raised,
 * right after the tries. A caller that knows its own cause (the live-row
 * sequence's stop) passes it instead. Never throws.
 */
function personaKillStopCause(key: string): string {
  const query = personaKillKeepGoingQuery
  if (query === undefined) return PERSONA_KILL_STOP_CAUSE_GENERIC
  try {
    if (query.isShuttingDown() === true) return PERSONA_KILL_STOP_CAUSE_SHUTDOWN
    if (query.isPersonaUp(key) !== true) return PERSONA_KILL_STOP_CAUSE_NOT_UP
  } catch {
    /* the generic cause below */
  }
  return PERSONA_KILL_STOP_CAUSE_GENERIC
}

/** What `retryPersonaKill` is given. */
export interface PersonaKillRetryOptions {
  /** stop between tries if the row becomes busy or is upgraded. */
  readonly tagUpgrade?: boolean
  /** True when the path read the row in a live state: each try is a tmux-touching kill (`AdKillCall`). */
  readonly rowReadLive: boolean
  /** The row state the path last read (`src/kill-retry.ts`'s seed): only a live one gets the tries. */
  readonly lastRead: KillRetrySeed
  /** The head of the tries' and reads' lines (`[slack] <site>: …`). */
  readonly site: string
  /** The persona's reference, for the read's lines. */
  readonly ref: string
  /** The wait between tries. */
  readonly clock: KillRetryWait
  /**
   * The caller's own keep-going check, asked beside the server's
   * (`personaKillKeepsGoing`): the tries go on only while both answer true
   * (the live-row sequence's: it is not stopped and the persona is not
   * latched). A throw counts as false. Absent: the server's alone.
   */
  readonly keepGoing?: () => boolean
}

/** What the between-try read of a persona's own row is called in that read's lines. */
const KILL_RETRY_READ_WHAT = 'status read between kill tries'

/**
 * The bounded retry of persona `key`'s kill inside a launch or recovery
 * attempt (`runKillRetry`, `src/kill-retry.ts`):
 *   - each try is one checked kill (`killPersonaInstance`,
 *     `KILL_CONTEXT_ATTEMPT`, with `deferUnavailableReport`), so a try's
 *     UNAVAILABLE answer arms nothing and starts nothing; every other answer
 *     is reported at once, as it stands at once;
 *   - the read between tries is the shared own-row `status` read
 *     (`readPersonaOwnRowStatus`): through `withOutageDetection`, so a CONFIG
 * answer raises `ad-config-malformed` and, inside the
 *     attempt, a failed read reports as any read does; a read of the
 *     persona's own row `pending` with no launch start, or an UNUSABLE NAME
 * answer, latches the persona, which ends the
 *     tries with no further kill;
 *   - the keep-going check (`personaKillKeepsGoing`, and the caller's own
 *     `options.keepGoing` when given) ends the tries with no further kill
 *     once the persona is latched, torn down or not up, or the server is
 *     shutting down (or the caller's check answers false);
 *   - only a seed read live gets the tries; any other kill is one try;
 *   - the persona's resumed launch not yet settled is held out of the
 *     resumed-launch rule while the tries run, and forgotten with nothing
 * counted once they ended it (`withResumeHeldForOwnKill`): CSCB's
 *     own kill is no failed resume.
 * Then, when the tries ended in a failure that no stop ended and the caller's
 * own keep-going check, when given, still answers true (`callerKeepsGoing`),
 * its outcome is reported once (`reportDeferredUnavailable`, with the kill's
 * declared call):
 * an UNAVAILABLE outcome arms the persona's retry timer once (the
 * kill-failed cause for `ErrTmuxKillFailed`) and, for a kill of a row read
 * live, an UNAVAILABLE other than `ErrTmuxKillFailed` starts or continues
 * its `tmux-unresponsive` condition. A success reports nothing more, and a
 * stop reports nothing, so no retry timer is armed for a latched persona or
 * for a caller stopped while its last try ran.
 * Answers the retry's result, its alert decision included, for the caller's
 * own handling of the outcome that stands. Never throws or rejects.
 */
export async function retryPersonaKill(key: string, options: PersonaKillRetryOptions): Promise<KillRetryResult> {
  const call = adKillCall(options.rowReadLive)
  let upgradeEligible = true
  // CSCB's own kill of the persona's row is no failed resume.
  const result = await withResumeHeldForOwnKill(key, () =>
    runKillRetry({
      instanceId: personaInstanceId(key),
      kill: () =>
        killPersonaInstance(key, { context: KILL_CONTEXT_ATTEMPT, rowReadLive: options.rowReadLive, deferUnavailableReport: true }),
      read: async () => {
        if (!options.tagUpgrade) return readPersonaKillRow(key, options.site, options.ref)
        const read = await readPersonaOwnRow(key, { site: options.site, what: KILL_RETRY_READ_WHAT, ref: options.ref })
        if (read.kind === OWN_ROW_READ_ROW && !read.latched) {
          upgradeEligible = read.row.labels?.tag_prompt !== '1' && ['waiting', 'pending', 'ask_user'].includes(read.row.state)
          return { kind: KILL_RETRY_READ_STATE, state: read.row.state }
        }
        if (read.kind === OWN_ROW_READ_SKIPPED) return { kind: KILL_RETRY_READ_SKIPPED }
        if (read.kind === OWN_ROW_READ_ABSENT) return { kind: KILL_RETRY_READ_NO_ROW }
        if (read.kind === OWN_ROW_READ_LATCHED || (read.kind === OWN_ROW_READ_ROW && read.latched)) return { kind: KILL_RETRY_READ_LATCHED }
        return { kind: KILL_RETRY_READ_FAILED, error: read.kind === OWN_ROW_READ_REFUSED ? read.error : undefined }
      },
      wait: options.clock,
      lastRead: options.lastRead,
      keepGoing: () => upgradeEligible && personaKillKeepsGoing(key) && (options.keepGoing === undefined || options.keepGoing() === true),
      log: (line) => console.error(line),
      logPrefix: `[slack] ${options.site}`,
    }),
  )
  if (result.outcome.kind === KILL_OUTCOME_NOT_KILLED && !killRetryStopped(result) && callerKeepsGoing(options)) {
    reportDeferredUnavailable(key, result.outcome.error, call)
  }
  return result
}

/**
 * The caller's own keep-going check of a persona's kill retry, asked once
 * more after the tries: true with no check given, false when it answers
 * anything but true or throws. A caller whose check answers false then (the
 * live-row sequence, stopped or latched while the last try ran) gets no
 * deferred report: the retry timer is not armed and no `tmux-unresponsive`
 * condition starts. Never throws.
 */
function callerKeepsGoing(options: PersonaKillRetryOptions): boolean {
  if (options.keepGoing === undefined) return true
  try {
    return options.keepGoing() === true
  } catch {
    return false
  }
}

/**
 * Raise the kill-failure alert that persona `key`'s kill retry decided
 * (`retried.alert`), at the restart path
 * (`_buildKillSessionAdapter`, `src/server.ts`) and the live-row sequence's
 * kills, after the standing outcome's own handling (a CONFLICT has
 * latched the persona with its own post; an UNAVAILABLE outcome has armed
 * its retry timer, `ErrTmuxKillFailed` with the kill-failed cause and never
 * the `tmux-unresponsive` condition) and, for the survivor version, before
 * the caller's next step. The context is `recovery` at the restart path
 * the live-row sequence's kills pass their request's context
 * (`recovery` for a sequence the collision ladder starts) and the server's
 * alerts (`buildLiveRowSequenceDeps`). Through the given kill-failure alerts, the
 * installed ones (`setKillFailureAlerts`) by default, which route it by
 * whether the persona is in the applied configuration now:
 *   - `survivor`: its destination, once for this retry, with no episode; or
 *     one `persona-kill-survivor` entry when not configured;
 *   - `ordinary`: its destination, once per kill-failure episode, closing
 *     with the latched sentence when the persona is latched now (the last
 *     outcome latched it, a read between tries did, or it latched while the
 *     tries ran), and otherwise with "CSCB keeps retrying"; or one
 *     `persona-kill-failed` entry when not configured.
 * The keep-going stop: a decision, `ordinary` or
 * `none` (an `ErrTmuxUnresponsive` stop with no survivor-naming failure
 * included), whose tries the keep-going check stopped while the persona is
 * not latched (it is torn down or not up, or the server is shutting down), or
 * whose last outcome's version re-check decided that the server stops, is
 * raised with
 * `stopped`, the last outcome's class and the stop's cause (`stopCause` when
 * the caller knows it, as the live-row sequence does for its own stop;
 * otherwise what the server's keep-going query tells now: the server is
 * shutting down, or the persona is torn down or not up, with the generic
 * `PERSONA_KILL_STOP_CAUSE_GENERIC` when it cannot tell; for a version
 * re-check's stop, that): it is no notice
 * inside a teardown window or not, so
 * the alerts post nothing, raise neither version, open no episode and write
 * one line naming the persona, the context, that class, that cause and the
 * redacted descriptions (the latest survivor-naming one included); for a
 * persona no longer in the applied configuration (one removed while the
 * tries ran) they also write that line's content as one
 * `persona-kill-failed` entry, with no alert text, and for a configured
 * persona the line only. With no
 * alerts installed, one line carries the decision instead, or, for a stopped
 * retry (its decision `none` included), the stop
 * (`personaKillStoppedNoAlertsLine`). A `none` decision whose tries were not
 * stopped does nothing. Never throws.
 *
 * [slack] <site>: kill for <ref>: the kill-failure alert's <version> version is not raised — no kill-failure alerts are installed; <descriptions>
 *
 * where `<descriptions>` is `last="<redacted>"` and `earlier survivor-naming="<redacted>"`, each when present, or `survivor-naming="<redacted>"`.
 */
export function raisePersonaKillFailureAlert(
  key: string,
  retried: KillRetryResult,
  site: string,
  ref: string,
  context: KillFailureAlertContext = KILL_FAILURE_CONTEXT_RECOVERY,
  alerts: KillFailureAlerts | undefined = killFailureAlerts,
  stopCause?: string,
): void {
  try {
    const decision = retried.alert
    const latched = retried.end === KILL_RETRY_END_READ_LATCHED || personaLatchedNow(key)
    const stopsServer = killOutcomeStopsServer(retried.outcome)
    const stopped = stopsServer || (retried.end === KILL_RETRY_END_STOPPED && !latched)
    // a stopped retry is recorded whatever its decision, a
    // `none` decision included (an `ErrTmuxUnresponsive` stop with no
    // survivor-naming failure); any other `none` decision does nothing.
    if (decision.kind === KILL_RETRY_ALERT_NONE && !stopped) return
    const { outcome } = retried
    // a stopped retry's one line names the last outcome's class and the stop's cause.
    const stop = stopped
      ? {
          lastOutcomeClass: outcome.kind === KILL_OUTCOME_NOT_KILLED ? outcome.errorClass : outcome.kind,
          stopCause: stopsServer ? PERSONA_KILL_STOP_CAUSE_RECHECK : (stopCause ?? personaKillStopCause(key)),
        }
      : undefined
    if (alerts === undefined) {
      // A stopped retry, its decision `none` included, is recorded by its stop line.
      console.error(
        stop === undefined
          ? `[slack] ${site}: kill for ${ref}: the kill-failure alert's ${decision.kind} version is not raised — no kill-failure alerts are installed; ${describeKillFailureDescriptions(decision)}`
          : personaKillStoppedNoAlertsLine(site, ref, decision, stop.lastOutcomeClass, stop.stopCause),
      )
      return
    }
    alerts.raise({ key, decision, latched, stopped, context, ...(stop ?? {}) })
  } catch (err) {
    console.error(`[slack] ${site}: kill for ${ref}: raising the kill-failure alert failed: ${describeThrownValue(err)}`)
  }
}

/**
 * `raisePersonaKillFailureAlert`'s one line for a kill retry whose tries were
 * stopped when no kill-failure alerts are installed: no version is raised; it names the stop's cause, the last
 * outcome's class and `decision`'s redacted descriptions (`no description`
 * for a `none` decision). Pure.
 *
 * [slack] <site>: kill for <ref>: the kill-failure alert is not raised — its tries were stopped (<cause>); its last outcome's class: <class>; no kill-failure alerts are installed; <descriptions>
 */
export function personaKillStoppedNoAlertsLine(
  site: string,
  ref: string,
  decision: KillRetryAlert,
  lastOutcomeClass: string,
  stopCause: string,
): string {
  return (
    `[slack] ${site}: kill for ${ref}: the kill-failure alert is not raised — its tries were stopped (${stopCause}); ` +
    `its last outcome's class: ${lastOutcomeClass}; no kill-failure alerts are installed; ` +
    `${describeKillFailureDescriptions(decision)}`
  )
}

/** One between-try `status` read of persona `key`'s own row, as the kill retry takes it. Never throws. */
async function readPersonaKillRow(key: string, site: string, ref: string): Promise<KillRetryRead> {
  const read = await readPersonaOwnRowStatus(key, { site, what: KILL_RETRY_READ_WHAT, ref })
  if (read.kind === OWN_ROW_STATUS_SKIPPED) return { kind: KILL_RETRY_READ_SKIPPED }
  switch (read.kind) {
    case OWN_ROW_STATUS_STATE:
      return { kind: KILL_RETRY_READ_STATE, state: read.state }
    case OWN_ROW_STATUS_ABSENT:
      return { kind: KILL_RETRY_READ_NO_ROW }
    case OWN_ROW_STATUS_LATCHED:
      return { kind: KILL_RETRY_READ_LATCHED }
    case OWN_ROW_STATUS_REFUSED:
      return { kind: KILL_RETRY_READ_FAILED, error: read.error }
  }
}

// ---------------------------------------------------------------------------
// The persona teardown's kill
// ---------------------------------------------------------------------------

/**
 * One CONFLICT or UNUSABLE NAME answer the persona teardown's kill met: where, its class (through
 * `src/ad-error-class.ts`) and the thrown value, raw, for the teardown's own
 * routing. Nothing latched on it. The shape is `KillRefusal`
 * (`src/checked-kill.ts`), whose notice builder the teardown uses.
 */
export type PersonaTeardownKillRefusal = KillRefusal

/**
 * What the persona teardown's kill answers: the bounded retry's result (the
 * outcome that stands, how the tries ended, and the kill-failure alert
 * decision, which the caller raises on the persona-teardown route), and every
 * CONFLICT or UNUSABLE NAME answer met, in order (a CONFLICT is never tried
 * again, so at most one comes from a try).
 */
export interface PersonaTeardownKillResult extends KillRetryResult {
  readonly refusals: readonly PersonaTeardownKillRefusal[]
}

/** What `killPersonaInstanceForTeardown` is given. */
export interface PersonaTeardownKillOptions {
  /** The wait between tries (production: `KILL_RETRY_SYSTEM_CLOCK`; a test passes `createFakeClock()`). */
  readonly clock: KillRetryWait
  /** The persona's reference for the lines; `persona=<key>` when absent. */
  readonly ref?: string
}

/** The line head of the persona teardown kill's tries and reads. */
const TEARDOWN_KILL_LOG_PREFIX = '[slack] persona teardown kill'

/** `err`'s class when it is CONFLICT or UNUSABLE NAME (by class), else undefined. Never throws. */
function teardownRefusalClassOf(err: unknown): PersonaTeardownKillRefusal['errorClass'] | undefined {
  try {
    const { errorClass } = classifyAdError(err)
    return errorClass === AD_ERROR_CLASS_CONFLICT || errorClass === AD_ERROR_CLASS_UNUSABLE_NAME ? errorClass : undefined
  } catch {
    return undefined
  }
}

/**
 * The persona teardown's kill of `cscb_<key>`: the bounded retry (`runKillRetry`, `src/kill-retry.ts`) on
 * `options.clock`, seeded as a live row the teardown has not read
 * (`KILL_RETRY_SEED_LIVE_UNREAD`), so its UNAVAILABLE outcomes get up to 3
 * tries 2 s apart:
 *   - each try is one checked kill (`killPersonaInstance` with
 *     `KILL_CONTEXT_TEARDOWN`): through `withOutageDetection` arming nothing,
 *     so no try arms a retry timer, starts a `tmux-unresponsive` condition or
 *     feeds the unclassified-error episode, and an ENVIRONMENT or CONFIG
 *     answer raises its outage only while the persona is in the applied
 *     configuration; an `ErrInvalidFlags` gets its one version re-check;
 *   - the read before each further try is one `status` of the row through
 *     `withOutageDetection` arming nothing too (`readTeardownKillRow`): a
 *     CONFIG answer raises `ad-config-malformed` for a configured persona
 * only, and the read latches nothing: no own-row latch
 *     step applies, so a `pending` row with no launch start is a live read
 *     and an UNUSABLE NAME answer a failed one, and the next try goes ahead;
 * the row-read rule's entry clear alone applies:
 *     a row read `waiting`, `working`, `ask_user` or `check_permission` of
 *     a key recorded with its mark set clears the key's entry;
 *   - no keep-going check: the teardown is not stopped by the persona being
 * latched or not up. Neither rule against starting a kill of a
 *     row last read `pending` nor a latch holds the kill's start back, so a
 *     `pending` row with no launch start, and a latched persona's row, get
 * its first try. Between tries the retry's own
 *     rule still applies: a CONFIG answer at a read that follows a read of
 * `pending` ends the tries with no further kill;
 *   - a CONFLICT is never tried again (the retry tries only UNAVAILABLE), and
 *     nothing latches on it or on an UNUSABLE NAME: each one met, at a try or
 *     at a read, is answered in `refusals` for the teardown's routing.
 * Nothing is reported after the tries: an UNAVAILABLE outcome that stands
 * arms no retry timer. When the tries decided the kill-failure alert's
 * ordinary version, the key's old-life hold (begun at apply step 1) is
 * marked kill-failed (`markOldLifeHoldKillFailed`);
 * no outcome ends the hold, a success included: the next read of the old
 * row does. No delete is made, whatever the outcome: the row is
 * kept. Each try and read is logged by the retry under
 * `[slack] persona teardown kill`. Never throws or rejects, and leaves no
 * timer pending once it settles.
 *
 * Before its first try it forgets the persona's launch-call window and its
 * "this launch's row" record (`forgetLaunchCalls`):
 * the teardown calls it once the persona's launch in flight has settled, so
 * no launch of the persona is left to record either.
 */
export async function killPersonaInstanceForTeardown(
  key: string,
  options: PersonaTeardownKillOptions,
): Promise<PersonaTeardownKillResult> {
  forgetLaunchCalls(key)
  const ref = options.ref ?? keyRef(key)
  const refusals: PersonaTeardownKillRefusal[] = []
  const result = await runKillRetry({
    instanceId: personaInstanceId(key),
    kill: async () => {
      const outcome = await killPersonaInstance(key, { context: KILL_CONTEXT_TEARDOWN })
      if (outcome.kind === KILL_OUTCOME_NOT_KILLED) {
        const errorClass =
          outcome.errorClass === AD_ERROR_CLASS_CONFLICT || outcome.errorClass === AD_ERROR_CLASS_UNUSABLE_NAME
            ? outcome.errorClass
            : undefined
        if (errorClass !== undefined) refusals.push({ at: KILL_REFUSAL_AT_KILL, errorClass, error: outcome.error })
      }
      return outcome
    },
    read: async () => {
      const read = await readTeardownKillRow(key)
      if (read.kind === KILL_RETRY_READ_FAILED) {
        const errorClass = teardownRefusalClassOf(read.error)
        if (errorClass !== undefined) refusals.push({ at: KILL_REFUSAL_AT_READ, errorClass, error: read.error })
      }
      return read
    },
    wait: options.clock,
    lastRead: KILL_RETRY_SEED_LIVE_UNREAD,
    log: (line) => console.error(line),
    logPrefix: `${TEARDOWN_KILL_LOG_PREFIX} for ${ref}`,
  })
  // tries that decided the ordinary kill-failure
  // alert mark the old life's hold kill-failed; nothing here ends it.
  markOldLifeHoldKillFailed(personaInstanceId(key), result)
  return { ...result, refusals: [...refusals] }
}

/**
 * Mark the old-life hold on `instanceId` kill-failed
 * when `retried`, a kill of the old row, decided the ordinary kill-failure
 * alert (`ErrTmuxKillFailed` after its tries, or any failure after a
 * survivor-naming one) and no stop ended its tries (`killRetryStopped`),
 * since a stopped kill raises no alert. A caller whose stop rule withholds
 * the alert for more (the start sweep, once it has stopped) does not call
 * it then. A success (`kill_sent` true or false, or after a survivor-naming
 * failure, whose survivor version never marks), a CONFLICT or an UNUSABLE
 * NAME with no survivor-naming failure before it, or any outcome that
 * decided no ordinary alert marks nothing. Nothing ends
 * the hold here, and with no hold set installed, or no hold on the id,
 * nothing happens. The mark lasts until the hold ends. Never throws.
 */
function markOldLifeHoldKillFailed(instanceId: string, retried: KillRetryResult): void {
  const holds = oldLifeHolds
  if (holds === undefined) return
  try {
    if (retried.alert.kind !== KILL_RETRY_ALERT_ORDINARY || killRetryStopped(retried)) return
    holds.markKillFailed(instanceId)
  } catch (err) {
    // Not reached (the hold set never throws); the hold stays as it was.
    console.error(`[slack] old-life hold: marking instanceId=${instanceId} kill-failed failed: ${describeThrownValue(err)}`)
  }
}

/** Who reads, in the clear line of the teardown kill's `status` read between its tries. */
export const TEARDOWN_KILL_STATUS_SITE: OwnRowReadSite = Object.freeze({ site: 'persona teardown kill', what: 'status read between tries' })

/**
 * One `status` read of persona `key`'s row between the teardown kill's tries
 * through `withOutageDetection` arming nothing (a
 * CONFIG answer raises `ad-config-malformed` for a configured persona only;
 * nothing is armed or reported). It latches nothing: of
 * the row-read rule only the entry clear applies (`decideRetiredEntryClear`
 * over the read of `cscb_<key>` with the installed store's mark,
 * `clearRetiredEntryOnRead`), so a row read live
 * other than `pending` of a key recorded with its mark set clears its entry,
 * with the store's one line naming `TEARDOWN_KILL_STATUS_SITE`. A read of
 * `ended` or `missing`, or no row, ends the old-life hold on `cscb_<key>`
 * (`noteOldLifeRowRead`). Its state, no row for
 * `ErrSpawnNotFound` (by class), or a failed read; what it answers is the same
 * whatever the clear or the hold's end did. Never throws.
 */
async function readTeardownKillRow(key: string): Promise<KillRetryRead> {
  try {
    const result = await withOutageDetection(
      key,
      undefined,
      'status',
      (client) => client.status({ instance_id: personaInstanceId(key) }),
      { oldLife: true, armsNothing: { personaConfigured: () => configuredReadingOf(key).configured } },
    )
    const clear = decideRetiredEntryClear({
      key,
      row: { ...result, instance_id: personaInstanceId(key) },
      configured: false,
      retiredMarked: retiredMarkOf(key),
    })
    if (clear !== undefined) clearRetiredEntryOnRead(key, clear, TEARDOWN_KILL_STATUS_SITE)
    // a row read `ended` or `missing` ends the key's old-life hold.
    noteOldLifeRowRead(personaInstanceId(key), { kind: OLD_LIFE_ROW_READ_STATE, state: result.state }, oldLifeReadName(TEARDOWN_KILL_STATUS_SITE))
    return { kind: KILL_RETRY_READ_STATE, state: result.state }
  } catch (err) {
    if (isAdErrorInstance(err, ErrSpawnNotFound)) {
      // no row ends the key's old-life hold.
      noteOldLifeRowRead(personaInstanceId(key), { kind: OLD_LIFE_ROW_READ_NO_ROW }, oldLifeReadName(TEARDOWN_KILL_STATUS_SITE))
      return { kind: KILL_RETRY_READ_NO_ROW }
    }
    return { kind: KILL_RETRY_READ_FAILED, error: err }
  }
}

/**
 * The row state the restart path's kill records in a latch:
 * the state its run last read, carried by `lastRead`, the run's `dead`
 * reading (`deadRowReadOf`): `ended` or `missing` as read, or no row for
 * `ErrSpawnNotFound`. `NOTHING_READ` when the reading carries no row state
 * (`ErrSystemInstallDisappeared`, which reads no row, or a reading made with
 * no `status` call): the latch then makes the one latch-time `status` read.
 */
function restartKillLastRead(lastRead: LivenessReading): LastRowRead {
  const rowRead = deadRowReadOf(lastRead)
  if (rowRead === undefined) return NOTHING_READ
  return rowRead === LIVENESS_DEAD_ROW_NO_ROW ? LATCH_ROW_STATE_NO_ROW : latchRowStateRead(rowRead)
}

/**
 * The restart path's latch for its kill's outcome (
 * `_buildKillSessionAdapter`, `src/server.ts`): a CONFLICT latches
 * persona `key` through the latch's CONFLICT entry with the refused
 * operation "P's next check or recovery", and an UNUSABLE NAME through the
 * unusable-name entry, each with the row state the restart run last read
 * (`lastRead`, its `dead` reading: `ended`, `missing` or no row;
 * `restartKillLastRead`), with no further `status` read; only when that
 * reading carries no row state (`ErrSystemInstallDisappeared`) is one
 * latch-time `status` read made, its lines prefixed `site` too. A read that
 * itself latches the persona leaves that latch standing. One line prefixed
 * `site`. With no latch installed nothing is read or set, and the line says
 * so. Answers true for those two classes (the restart work answers
 * `latched`), false for every other outcome, for which it does nothing. The
 * kill is never repeated. Never throws.
 */
export async function latchOnRestartKillOutcome(
  key: string,
  outcome: KillOutcome,
  site: string,
  lastRead: LivenessReading,
): Promise<boolean> {
  return latchOnKillOutcomeAt(key, outcome, site, keyRef(key), restartKillLastRead(lastRead))
}

/**
 * The latch for a kill's standing outcome inside a launch or recovery
 * attempt: a CONFLICT latches persona
 * `key` through the latch's CONFLICT entry (`conflictAt`) with the refused
 * operation "P's next check or recovery", and an UNUSABLE NAME through the
 * unusable-name entry (`unusableNameAt`), each with `lastRead`, the row
 * state the path last read (one latch-time `status` read only when it read
 * nothing), its line prefixed `site`. Answers true for those two classes,
 * false for every other outcome, for which it does nothing. The kill is
 * never repeated. Never throws.
 */
async function latchOnKillOutcomeAt(
  key: string,
  outcome: KillOutcome,
  site: string,
  ref: string,
  lastRead: LastRowRead,
): Promise<boolean> {
  if (outcome.kind !== KILL_OUTCOME_NOT_KILLED) return false
  if (outcome.errorClass === AD_ERROR_CLASS_CONFLICT) {
    await conflictAt(key, outcome.error, REFUSED_OPERATION_NEXT_CHECK_OR_RECOVERY, lastRead, 'kill', ref, site)
    return true
  }
  if (outcome.errorClass === AD_ERROR_CLASS_UNUSABLE_NAME) {
    await unusableNameAt(key, outcome.error, lastRead, site, 'kill', ref)
    return true
  }
  return false
}

// ---------------------------------------------------------------------------
// A launch's failure: the plain spawn's handling and LAUNCH FAILURE
// ---------------------------------------------------------------------------

/** The tail of the one line a launch's LAUNCH FAILURE writes. */
const LAUNCH_FAILURE_LINE_TAIL = ' — a counted launch failure; nothing is killed and no spawn is made in its place'

/**
 * Whether `err` is a LAUNCH FAILURE (`ErrTmuxSessionCreate`), decided by class
 * (`classifyAdError`): a launch whose session-creating call failed, after
 * "duplicate session" (the new row ended, unless the end write was not
 * applied) or otherwise (a fresh spawn's row left `pending`, never CSCB's
 * own launch). Never throws.
 */
function isLaunchFailure(err: unknown): boolean {
  return classifyAdError(err).errorClass === AD_ERROR_CLASS_LAUNCH_FAILURE
}

/**
 * The result of a launch whose `ErrTmuxSessionCreate` (LAUNCH FAILURE) is
 * one counted launch failure, once its caller has written the line, the notice and the
 * `spawn-failed` entry. Nothing is killed because of it and no launch
 * follows it. The persona's retry timer is armed at once, with no `get`
 * first, in pending-only mode (`armPendingOnlyAfterLaunchFailure`,
 * HO rev 28), so that the retry's read of the row decides, with
 * neither `session_restart_delay` nor `health_check_interval` needed:
 *   - a fresh spawn's launch that failed other than by "duplicate session"
 *     leaves its row `pending`, covered unless its key is retired with no
 * "new life has begun" mark. It is never CSCB's own launch:
 *     the call neither returned success nor timed out, so its window has no
 *     end (`launchCallWithWindow`) and no own-launch record is set.
 * The retries wait it out through the pending-row rule
 * : it is never killed, gets at most the held post at B, and P
 * is brought up once agent-director marks it `missing`;
 *   - after "duplicate session" agent-director ended the new row (`ended`),
 *     and a leftover's hooks never revive it; only an end write that was
 *     not applied leaves it `pending`, waited out the same way;
 *   - a `resume`'s or a reuse's row reads as agent-director's restore left
 *     it; one still `pending` is handled as a failed fresh spawn's.
 * Answers `failed` marked `countedClass`, and `pendingOnlyArmed` when the
 * timer was armed (inside a launch attempt with a sink installed). Never
 * throws.
 */
function launchFailureResult(key: string): SpawnPersonaResult {
  return armPendingOnlyAfterLaunchFailure(key)
    ? { key, action: 'failed', countedClass: true, pendingOnlyArmed: true }
    : { key, action: 'failed', countedClass: true }
}

/**
 * A launch's `ErrInvalidFlags` at a site that gives it no meaning (
 * a plain spawn and a `resume`; the reuse spawn holds the
 * persona instead, `invalidFlagsAtReuse`): exactly one immediate version
 * re-check through the `ErrInvalidFlags` step
 * (`classifyWithInvalidFlagsRecheck`), then:
 *   - a stop the re-check decides: one line (`what` names the call), and
 *     `failed` marked `stopping`: nothing posted, and the launch it ends is
 * not counted;
 * - any other re-check answer: UNCLASSIFIED row: the
 *     outage state's site entry (`reportUnclassifiedAtSite`, with the
 *     declared `verb`) arms the persona's retry timer with the UNCLASSIFIED
 *     cause and reports it to the persona's unclassified-error episode, one
 *     refusal line, and `failed`, which the launch answers as `retrying`
 *     when the timer was armed (`retryingWhenArmed`).
 * No spawn-failure notice, no `spawn-failed` entry, nothing counted, and no
 * further launch, delete or kill. Each line is built from the
 * classification's rendered fields, never from the error itself. Never
 * throws.
 */
async function invalidFlagsUnclassifiedAt(
  key: string,
  err: InvalidFlagsError,
  verb: 'spawn' | 'resume',
  what: string,
  ref: string,
): Promise<SpawnPersonaResult> {
  const step = await classifyWithInvalidFlagsRecheck(err)
  const recheck = `after one immediate agent-director version re-check: ${step.recheck.kind}`
  if (step.recheck.kind === RECHECK_OUTCOME_STOP) {
    console.error(
      `[slack] spawnForPersona: ${what} failed for ${ref}: ${describeAdErrorClassification(step.classification)} (${recheck})`,
    )
    return { key, action: 'failed', stopping: true }
  }
  reportUnclassifiedAtSite(key, err, verb, step.classification)
  logRefusal('spawnForPersona', what, ref, `${describeAdErrorClassification(step.classification)} (${recheck})`)
  return { key, action: 'failed' }
}

/**
 * A plain spawn's failure by class, once the one
 * plain-spawn outcome handler (`plainSpawnOutcomeAt`) has taken its
 * collision, with no further launch in the attempt:
 *   - `ErrInvalidFlags`: one immediate version re-check, then UNCLASSIFIED
 * (`invalidFlagsUnclassifiedAt`);
 *   - DIRECTORY (`ErrCwdNotFound`, `ErrCwdNotADirectory`, by class): `failed`
 *     quietly (the spawn's wrapper raised `cwd-unreachable`);
 *   - the refusal handling (`launchRefusalAt`): a CONFLICT, the pre-spawn
 *     scan's refusal (no row written) or one after "duplicate session" (the
 *     new row ended, unless agent-director's end write was not applied)
 *     alike (CSCB does not tell them apart by their words), latches with the
 *     refused operation "plain spawn" and `lastRead`, with nothing counted
 *     and no kill; an
 *     UNUSABLE NAME latches; UNAVAILABLE, ENVIRONMENT, CONFIG and
 *     UNCLASSIFIED answer `failed` with no notice, the reporting point having
 *     armed the persona's retry timer, raised the outage or fed the
 *     unclassified-error episode by class;
 *   - an UNAVAILABLE refusal (a launch timeout, the pre-spawn scan that could
 *     not answer, "duplicate session"'s unreadable or ambiguous holder, and
 *     the re-lookup after "duplicate session" that could not answer, whose
 *     new row agent-director ended, included) is then followed by the one
 * `get` and its decision (`afterLaunchUnavailable`);
 *   - LAUNCH FAILURE (`ErrTmuxSessionCreate`): one line (`what` names the
 *     spawn), a `spawn-failed` entry at start and the spawn-failure notice,
 *     and one counted launch failure (`launchFailureResult`): nothing is
 * killed, no spawn is made in its place, and the persona's
 *     retry timer is armed at once in pending-only mode. Unless it followed
 *     "duplicate session", its row stays `pending`, never CSCB's own launch
 *     (the call set no window end), and the retries wait it out through the
 * pending-row rule until agent-director marks it `missing`;
 *   - any other value (a STATE or GONE name a plain spawn gives no meaning):
 * UNCLASSIFIED row through the site entry
 *     (`reportUnclassifiedAtSite`), one refusal line, `failed`, no notice.
 * Only a LAUNCH FAILURE reaches the spawn-failure notice. Never throws.
 */
async function plainSpawnFailedAt(
  persona: Persona,
  err: unknown,
  isStartup: boolean,
  ref: string,
  what: string,
  lastRead: LastRowRead,
): Promise<SpawnPersonaResult> {
  const { key } = persona
  // the plain spawn gives ErrInvalidFlags no meaning.
  if (isInvalidFlagsError(err)) return invalidFlagsUnclassifiedAt(key, err, 'spawn', what, ref)
  // `cwd-unreachable` was raised by the spawn's wrapper.
  if (classifyAdError(err).errorClass === AD_ERROR_CLASS_DIRECTORY) return { key, action: 'failed' }
  const refused = await launchRefusalAt(key, err, 'spawn', what, ref, lastRead)
  // an UNAVAILABLE outcome (a launch timeout, HO rev 15's
  // pre-spawn scan that could not answer, HO rev 20's holder, HO rev 26's
  // re-lookup included) is followed by one `get`, and no launch, in this attempt.
  if (refused) {
    return isUnavailableRefusal(refused, err)
      ? afterLaunchUnavailable({ persona, isStartup, ref, verb: 'spawn', what }, err, refused)
      : refused
  }
  if (isLaunchFailure(err)) {
    const e = err instanceof AgentDirectorError ? err : new AgentDirectorError('spawn', 'UnknownError', String(err))
    const described = describeAgentDirectorFailure(e)
    console.error(`[slack] spawnForPersona: ${what} failed for ${ref}: ${described}${LAUNCH_FAILURE_LINE_TAIL}`)
    if (isStartup) recordStartupError(STARTUP_ERROR_SPAWN_FAILED, `${what} failed for ${ref}: ${described}`)
    notifySpawnFailure(key, e, isStartup)
    return launchFailureResult(key)
  }
  // a name the plain spawn gives no meaning.
  const classification = unclassifiedClassificationOf(err)
  reportUnclassifiedAtSite(key, err, 'spawn', classification)
  logRefusal('spawnForPersona', what, ref, describeAdErrorClassification(classification))
  return { key, action: 'failed' }
}

/** What a plain-spawn site gives the one plain-spawn outcome handler (`plainSpawnOutcomeAt`). */
export interface PlainSpawnSite<R> {
  readonly persona: Persona
  /** Whether the launch is part of the start pass (startup-errors entries are written only then). */
  readonly isStartup: boolean
  readonly ref: string
  /** The captured configuration; the payload is built after this call's preparation. */
  readonly config: PersonaConfig
  /** What the handler's lines call the spawn. */
  readonly what: string
  /** The row state the site last read before the spawn: the state a CONFLICT or UNUSABLE NAME latch records. */
  readonly lastRead: LastRowRead
  /**
   * Whether a DIRECTORY failure (`ErrCwdNotFound`, `ErrCwdNotADirectory`) is
   * marked `countedClass`: the live-row sequence's launch entry counts a
   * failure only when it is marked, while the restart path
   * counts any `failed` result that is not stopping. Absent: not marked.
   */
  readonly marksDirectoryCounted?: boolean
  /** The site's line for a success, given the spawn's result. */
  readonly spawnedLine: (launched: SpawnResult) => string
  /**
   * The site's `ErrInstanceIdCollision` row: the
   * collision ladder's get-then-act (its first run after the first spawn,
   * its one re-run after a later plain spawn's collision,
   * `plainSpawnCollisionAtLadder`), or, at the live-row sequence's launch
   * entry, the sequence's end without its launch, whose retry runs
   * get-then-act. Never the spawn-failure notice.
   */
  readonly collided: (err: unknown) => Promise<R>
}


export async function plainSpawnOutcomeAt<R>(site: PlainSpawnSite<R>): Promise<SpawnPersonaResult | R> {
  const { persona, isStartup, ref, config } = site
  const { key } = persona
  let launched: SpawnResult
  try {
    launched = await launchCallWithWindow(persona, 'spawn', (client, preparation, folder) =>
      spawnPreparedPersona(client, persona, config, preparation, folder))
  } catch (err) {
    const promptFailure = promptFailureResult(key, err)
    if (promptFailure) return promptFailure
    if (isAdErrorInstance(err, ErrInstanceIdCollision)) {
      return site.collided(err)
    }
    // a latch re-check's retry whose answer is definite clears
    // the latch before the answer's class handling.
    if (isDefiniteLaunchAnswer(err, 'spawn')) clearLatchBeforeOutcome(key)
    const notSpawned = await plainSpawnFailedAt(persona, err, isStartup, ref, site.what, site.lastRead)
    return site.marksDirectoryCounted === true ? withDirectoryCounted(notSpawned, err) : notSpawned
  }
  console.error(site.spawnedLine(launched))
  // a latch re-check's retry that was not refused clears the
  clearLatchBeforeOutcome(key)
  afterLaunchSucceeded(key, ref, LAUNCH_VERB_SPAWN, launched)
  return { key, action: 'spawned' }
}

// ---------------------------------------------------------------------------
// ErrJsonlMissing diagnostic
// ---------------------------------------------------------------------------

/** The startup-errors class of an inconclusive lost-transcript diagnosis. */
export const JSONL_DIAGNOSIS_INCONCLUSIVE_ENTRY_CLASS = 'jsonl-diagnosis-inconclusive'

/**
 * What every text of the lost-transcript diagnosis says about the persona
 * after `ErrJsonlMissing`: its log lines and startup-errors
 * details ("the persona is …") and its persona notices ("I was …"). The
 * persona is brought up fresh by a reuse spawn of its own id, and its row is
 * kept; none of them says the row goes away.
 */
export const JSONL_DIAGNOSIS_REUSE_WORDING =
  'brought up fresh by a reuse spawn of the same instance, and its row is kept (its prior sessions retained in the same life)'

/** What the lost-transcript diagnosis concluded. */
type JsonlDiagnosisVerdict = 'inconclusive'

/**
 * The lost-transcript diagnosis's answer when it read the row (or found
 * none): its verdict, and the persona notice it holds back until the reuse
 * spawn after it succeeds (`notice`). Its log line and startup-errors entry were written already.
 */
interface JsonlDiagnosis {
  readonly verdict: JsonlDiagnosisVerdict
  readonly notice?: string
}

/** The source tokens agent-director stamps on each candidate it stat'd
 *  (AD's `jsonlAttempt.source`): the persisted jsonl_path column, the
 *  CLAUDE_CONFIG_DIR-aware recomputed fallback, for the latest session only. Kept as the literal token set AD emits — never a version check. */
type AdJsonlCandidateSource = 'persisted' | 'fallback'

/** Single source of truth for the tokens the candidate parser anchors on. */
const AD_JSONL_CANDIDATE_SOURCES: readonly AdJsonlCandidateSource[] = [
  'persisted',
  'fallback',
]

/** One transcript candidate agent-director reported trying on resume. */
export interface JsonlCandidate {
  /** Provenance as reported by agent-director (see AdJsonlCandidateSource). */
  source: string
  path: string
  /** The stat error agent-director reported. */
  note: string
}

/**
 * Best-effort parse of an ErrJsonlMissing description into the candidate list
 * AD enumerates as `<source> <path> (<stat error>)`, joined by "; ".
 *
 * Returns [] when the description does not carry the enumerated detail — the
 * case for any AD whose ErrJsonlMissing message predates the per-candidate
 * enumeration delivered by AD. Callers MUST treat [] as "AD gave no
 * path detail", never as proof that no paths exist. Quote AD's description instead.
 *
 * Strictly non-throwing and version-agnostic: it keys off the literal
 * `persisted` / `fallback` source tokens, not any version string.
 * An AD that emits only a subset of those tokens simply yields fewer matches.
 */
function parseJsonlMissingCandidates(description: string): JsonlCandidate[] {
  if (!description) return []
  const out: JsonlCandidate[] = []
  // AD renders each attempt as: `<source> <path> (<stat error>)`.
  // Anchor on the known source tokens so unrelated prose is ignored.
  const re = new RegExp(
    `(${AD_JSONL_CANDIDATE_SOURCES.join('|')})\\s+(\\S+)\\s+\\(([^)]*)\\)`,
    'g',
  )
  let m: RegExpExecArray | null
  while ((m = re.exec(description)) !== null) {
    out.push({ source: m[1], path: m[2], note: m[3] })
  }
  return out
}

/** The candidate list's text when no transcript path could be determined. */
export const JSONL_NO_CANDIDATES_TEXT = '(no transcript path could be determined)'

/**
 * The candidate list as every text of the lost-transcript diagnosis quotes it
 * each candidate as `<source> <path> (<note>)`,
 * joined by "; ", or `JSONL_NO_CANDIDATES_TEXT` when there is none. Every
 * field can carry agent-director's text (its description's enumeration, or a
 * path read from its row), so each is rendered by `renderLogMessageText`
 * (redacted, on one line, capped) before it is joined, for the log line and
 * the startup-errors entry. Not escaped for Slack: a notice quotes the joined
 * text through its own builder (`jsonlCandidatesInconclusiveNoticeText`,
 * `jsonlRowAbsentInconclusiveNoticeText`),
 * which caps the quote as one and escapes it once. Pure; never throws.
 */
export function jsonlCandidatesText(candidates: readonly JsonlCandidate[]): string {
  if (candidates.length === 0) return JSONL_NO_CANDIDATES_TEXT
  return candidates
    .map((c) => `${renderLogMessageText(c.source)} ${renderLogMessageText(c.path)} (${renderLogMessageText(c.note)})`)
    .join('; ')
}

/**
 * Describe AD's resume refusal before a reuse resets the row. AD's own-row
 * read still controls refusal and latch handling. An ErrJsonlMissing says the
 * current transcript was unavailable to resume; it does not establish actual
 * history loss. Report AD references and candidate facts without local lookup
 * or Slack archive evidence, and retain uncertainty in the operator notice.
 */
async function diagnoseJsonlMissing(
  persona: Persona,
  err: AgentDirectorError,
  isStartup: boolean,
  read: { lastRead?: LatchRowState; rowAgent?: RowAgentKind },
  ready?: () => boolean,
): Promise<JsonlDiagnosis | RefusedSiteResult | LatchedSiteResult | { key: string; action: typeof SPAWN_ACTION_RETRYING | 'deferred' }> {
  const { key } = persona
  const ref = personaRef(persona)
  // --- 1. What paths did AD try, and from where? -------------------------
  // err.errDescription is AD's detail string. The rich format (AD,
  // shipped in v0.10.0) enumerates `<source> <path> (<err>)`; pre-ADs do
  // not. Parse defensively — [] means "no AD detail", not "no paths".
  const adCandidates = parseJsonlMissingCandidates(err.errDescription ?? '')

  // --- 2. Read the row before the reuse spawn resets it (best-effort). ----
  // this get is the path's last read of the row before the
  // reuse spawn, so `read.lastRead` records what it gave.
  const instanceId = personaInstanceId(key)
  const what = 'ErrJsonlMissing diagnosis get'
  const ownRead = await readPersonaOwnRow(key, { site: 'spawnForPersona', what, ref })
  if (ownRead.kind === OWN_ROW_READ_SKIPPED) return { key, action: 'deferred' }
  if (ready?.() === false) return { key, action: SPAWN_ACTION_RETRYING }
  if (ownRead.kind === OWN_ROW_READ_LATCHED) {
    // an UNUSABLE NAME answer latched the persona.
    // No diagnosis is reported; the caller launches nothing.
    read.lastRead = LATCH_ROW_STATE_UNREADABLE
    return { key, action: 'latched' }
  }
  // the get is awaited, and the persona may have latched
  // elsewhere meanwhile (the health tick's liveness read): no
  // diagnosis is reported, and the caller launches nothing.
  if (latchedAfterOwnRowRead(key, 'spawnForPersona', what, ref)) return { key, action: 'latched' }
  if (ownRead.kind === OWN_ROW_READ_REFUSED) {
    // a read error on this get is a refusal (the get
    // runs inside the launch attempt, so it arms the retry timer; `get` is
    // not tmux-touching, so it starts no condition). No diagnosis is
    // reported; the caller launches nothing.
    const refused = refusalAt(key, ownRead.error, 'get', 'spawnForPersona', what, ref)
    if (refused) return refused
    // Not reached: every `get` error but ErrSpawnNotFound and UNUSABLE NAME
    // is a refusal. Any other ends the ladder 'failed' as a refusal does: no
    // diagnosis, no launch, no spawn-failure notice.
    console.error(`[slack] spawnForPersona: ${what} failed for ${ref}: ${describeAdFailureForLog(ownRead.error)} — nothing more is called`)
    return { key, action: 'failed' }
  }
  if (ownRead.kind === OWN_ROW_READ_ABSENT) {
    read.lastRead = LATCH_ROW_STATE_NO_ROW
    // (a) Row already gone (ErrSpawnNotFound) — cannot enrich or classify.
    // Inconclusive: the row could not be consulted at all, so whether history
    // was lost is unknown. Report it as uncertainty, not reassurance.
    const adDetail = adCandidates.length
      ? jsonlCandidatesText(adCandidates)
      : renderLogMessageText(err.errDescription) || '(no path detail from agent-director)'
    reportInconclusiveDiagnosis(ref, instanceId, JSONL_ROW_ABSENT_REASON_LEAD + adDetail, isStartup, err)
    return { verdict: 'inconclusive', notice: jsonlRowAbsentInconclusiveNoticeText(adDetail) }
  }
  const row = ownRead.row
  read.lastRead = latchRowStateRead(row.state)
  // this newer read's own Agent reading, for the reuse's success line: the
  // row it replaces is the one read here, not the one the `resume` was decided on.
  read.rowAgent = compareRowAgent(row.agent, persona.agent).kind
  // a persona this read latched is not brought up fresh, so
  // the diagnosis, whose texts say it is, is not reported either.
  if (ownRead.latched) return { key, action: 'latched' }

  const candidateStr = adCandidates.length > 0
    ? jsonlCandidatesText(adCandidates)
    : renderLogMessageText(err.errDescription) || '(no candidate detail from agent-director)'
  const detailProvenance = 'reported by agent-director'
  const reason = `${describeTranscriptReference(row)}; ErrJsonlMissing does not establish whether prior conversation history was lost`
  reportInconclusiveDiagnosis(ref, instanceId, jsonlCandidatesReasonLead(reason, detailProvenance) + candidateStr, isStartup, err)
  return { verdict: 'inconclusive', notice: jsonlCandidatesInconclusiveNoticeText(reason, detailProvenance, candidateStr) }
}

/**
 * the log line and, at start, the startup-errors
 * entry (`JSONL_DIAGNOSIS_INCONCLUSIVE_ENTRY_CLASS`) for an INCONCLUSIVE
 * `ErrJsonlMissing` diagnosis, one where whether prior history was lost
 * could not be determined. `reason` is the whole reason (CSCB's lead
 * followed by the text quoted from agent-director's description or row, as
 * given). The persona notice is not built here: the caller answers it
 * (`jsonlRowAbsentInconclusiveNoticeText`,
 * `jsonlCandidatesInconclusiveNoticeText`) and posts it once the reuse spawn
 * has brought the persona up. Never throws.
 */
function reportInconclusiveDiagnosis(
  ref: string,
  instanceId: string,
  reason: string,
  isStartup: boolean,
  err: AgentDirectorError,
): void {
  const detail =
    `${ref} instance=${instanceId}: resume threw ErrJsonlMissing and the persona is ` +
    `${JSONL_DIAGNOSIS_REUSE_WORDING}, but diagnosis was INCONCLUSIVE — could not determine whether conversation ` +
    `history was lost because ${reason}.`
  console.error(`[slack] ErrJsonlMissing diagnostic: ${detail}`)
  if (isStartup) recordStartupError(JSONL_DIAGNOSIS_INCONCLUSIVE_ENTRY_CLASS, detail, describeAgentDirectorFailure(err))
}

/** The inconclusive diagnosis's reason lead when the persona's agent-director row is absent (`ErrSpawnNotFound`). */
const JSONL_ROW_ABSENT_REASON_LEAD = 'the agent-director row is absent (ErrSpawnNotFound); AD reported: '

/** The inconclusive diagnosis's reason lead when the row was read: CSCB's `reason` and the candidates' provenance. */
function jsonlCandidatesReasonLead(reason: string, detailProvenance: string): string {
  return `${reason}. Transcript candidates tried (${detailProvenance}): `
}

/**
 * The INCONCLUSIVE diagnosis notice text: `reasonLead` (CSCB's own words,
 * which may hold a value from agent-director's row already rendered through
 * `renderLogMessageText`) followed by
 * `quoted` (text taken from agent-director's description or row) through
 * `renderLogMessageText` (redacted, on one line, capped at
 * `MAX_LOGGED_MESSAGE_LENGTH`). Each is then escaped once
 * for Slack (`escapeSlackControlCharacters`); the log line and the
 * startup-errors entry stay unescaped. It says the persona is brought up
 * fresh by a reuse spawn and its row is kept (`JSONL_DIAGNOSIS_REUSE_WORDING`),
 * and is worded as uncertainty, not loss: a false "your history was
 * destroyed" is its own harm.
 */
function jsonlInconclusiveNoticeText(reasonLead: string, quoted: string): string {
  return (
    `⚠️ CSCB: on restart I was ${JSONL_DIAGNOSIS_REUSE_WORDING}; I could not determine whether my prior ` +
    `conversation history was preserved (diagnosis inconclusive: ${escapeSlackControlCharacters(reasonLead)}` +
    `${escapeSlackControlCharacters(renderLogMessageText(quoted))}). An operator should investigate.`
  )
}

/**
 * the persona notice of an `ErrJsonlMissing`
 * diagnosis that is INCONCLUSIVE because the persona's agent-director row is
 * absent (`ErrSpawnNotFound`): the "AD reported:" shape, quoting
 * `adReported` (the paths agent-director's description enumerates, or its
 * redacted description) through `renderLogMessageText`,
 * escaped for Slack.
 * Pure; exported for the notice catalogue.
 */
export function jsonlRowAbsentInconclusiveNoticeText(adReported: string): string {
  return jsonlInconclusiveNoticeText(JSONL_ROW_ABSENT_REASON_LEAD, adReported)
}

/**
 * the persona notice of an `ErrJsonlMissing`
 * diagnosis that is INCONCLUSIVE with the row read: the "Transcript candidates tried" shape, with
 * CSCB's `reason`, the candidates' `detailProvenance`, and `candidates` (the
 * paths tried, from agent-director's description or row) through
 * `renderLogMessageText`, the reason and the quoted text
 * escaped for Slack. Pure; exported for the notice
 * catalogue.
 */
export function jsonlCandidatesInconclusiveNoticeText(reason: string, detailProvenance: string, candidates: string): string {
  return jsonlInconclusiveNoticeText(jsonlCandidatesReasonLead(reason, detailProvenance), candidates)
}

// ---------------------------------------------------------------------------
// The no-transcript step
// ---------------------------------------------------------------------------

/** `resume`'s no-transcript answers, which go on to a reuse spawn of the same id, by class. */
const NO_TRANSCRIPT_RESUME_ERROR_CLASSES = [ErrNoSessionId, ErrJsonlMissing, ErrJsonlNeverWritten] as const

/**
 * Whether `err` is one of `resume`'s no-transcript answers (`ErrNoSessionId`,
 * `ErrJsonlMissing`, `ErrJsonlNeverWritten`), decided by class
 * (`isAdErrorInstance`, `src/ad-error-class.ts`).
 */
export function isNoTranscriptResumeError(err: unknown): err is AgentDirectorError {
  return NO_TRANSCRIPT_RESUME_ERROR_CLASSES.some((errorClass) => isAdErrorInstance(err, errorClass))
}

/** What the no-transcript step is told by its caller. */
interface NoTranscriptReuseOptions {
  /** A covered reconnect must still own its run/request after the diagnosis read. */
  readonly ready?: () => boolean
  /** Covered reconnect enters launch policy only after the diagnosis succeeds. */
  readonly reuse?: (options: ReuseSpawnOptions) => Promise<ReuseSpawnResult>
  /** Whether the launch is part of the start pass (startup-errors entries are written only then). */
  readonly isStartup: boolean
  /** The row state the caller last read before the `resume` (the diagnosis's read replaces it when it makes one); `NOTHING_READ` at the forced `resume`, which read nothing. */
  readonly lastRead: LastRowRead
  /** The store's reading of the key when the launch attempt started, for the reuse (`ReuseSpawnOptions.retiredAtStart`). */
  readonly retiredAtStart: RetiredKeyAttemptStart | undefined
  /**
   * Set only by the forced `resume`'s seam (`_forceResumeForPersona`): what
   * its lines call the forced launch, passed on to the reuse
   * (`ReuseSpawnOptions.forcedWhat`).
   */
  readonly forcedWhat?: string
  /** What the reading that decided the `resume` showed of the row's Agent, for the reuse's success line (`ReuseSpawnOptions.rowAgent`). */
  readonly rowAgent?: RowAgentKind
}

/**
 * The no-transcript step: what follows a
 * `resume` of persona `persona`'s id that answered `ErrNoSessionId`,
 * `ErrJsonlNeverWritten` or `ErrJsonlMissing` (`err`, by class;
 * `isNoTranscriptResumeError`). The collision ladder (`resumeOrFreshSpawn`)
 * and the live-row sequence's launch entry's `resume` leg
 * (`sequenceLaunchCall`), as well as covered reconnect, use it. The row `resume` refused for these
 * reasons is finished, so no live-row sequence is needed first.
 *   - `ErrJsonlMissing`: the lost-transcript diagnosis runs first
 *     (`diagnoseJsonlMissing`), because the reuse spawn resets the row it
 *     reads. Its latched and refused answers end the step with no launch
 * , and are answered as they are.
 *   - Then one reuse spawn of the same id (`reuseSpawnForPersona`), with the
 *     row state last read: the diagnosis's read when it made one, else
 *     `options.lastRead`, and the forced launch's name (`options.forcedWhat`)
 *     when the forced `resume` gave one.
 *   - A `fresh-retired` success (a retired key's, whose mark the reuse set,
 *) is answered as it is, after any of the three answers
 * (success row): no amnesia result, and the diagnosis's
 *     persona notice is not posted, with one line when it had one.
 *   - A `spawned` success answers `fresh-after-inconclusive-amnesia` after
 *     `ErrJsonlMissing`, and only then posts the diagnosis's persona
 *     notice, which says the persona was brought up fresh; `spawned` for the
 *     other two answers, which lost no history.
 * - Every other answer is the reuse spawn's (`reuseSpawnFailedAt`),
 *     its collided answer included, which each caller handles; the
 *     diagnosis's notice is not posted for it, and a later attempt makes its
 *     own diagnosis.
 * Nothing here deletes, kills or makes a plain spawn. Never throws.
 */
async function noTranscriptReuse(
  persona: Persona,
  config: PersonaConfig,
  err: AgentDirectorError,
  options: NoTranscriptReuseOptions,
): Promise<ReuseSpawnResult> {
  const { key } = persona
  if (options.ready?.() === false) return { key, action: SPAWN_ACTION_RETRYING }
  let diagnosis: JsonlDiagnosis | undefined
  // the diagnosis `get`, when made, is the last read before the reuse, and
  // its row's own Agent reading is the one the reuse reports on.
  const diagnosisRead: { lastRead?: LatchRowState; rowAgent?: RowAgentKind } = {}
  if (isAdErrorInstance(err, ErrJsonlMissing)) {
    const diagnosed = await diagnoseJsonlMissing(persona, err, options.isStartup, diagnosisRead, options.ready)
    if ('action' in diagnosed) return diagnosed
    diagnosis = diagnosed
  }
  if (options.ready?.() === false) return { key, action: SPAWN_ACTION_RETRYING }
  // A diagnosis `get` that read the row reports its own Agent reading; one
  // that read no row leaves none (its no-row clause needs none), so an older
  // match is never reported for a row read since. With no diagnosis `get`,
  // the reading that decided the `resume` is the newest.
  const rowAgent = diagnosisRead.lastRead === undefined ? options.rowAgent : diagnosisRead.rowAgent
  const reuseOptions: ReuseSpawnOptions = {
    isStartup: options.isStartup,
    lastRead: diagnosisRead.lastRead ?? options.lastRead,
    retiredAtStart: options.retiredAtStart,
    forcedWhat: options.forcedWhat,
    rowAgent,
  }
  const result = await (options.reuse ? options.reuse(reuseOptions) : reuseSpawnForPersona(persona, config, reuseOptions))
  // success row: a retired key's success is `fresh-retired`,
  // its mark set by the reuse; the amnesia results are for any other key.
  if (result.action === SPAWN_ACTION_FRESH_RETIRED) {
    if (diagnosis?.notice !== undefined) {
      console.error(
        `[slack] spawnForPersona: ${personaRef(persona)}'s key is retired, so its reuse spawn answered ${SPAWN_ACTION_FRESH_RETIRED} — answering it, not an amnesia result; the lost-transcript diagnosis's persona notice is not posted`,
      )
    }
    return result
  }
  if (diagnosis === undefined || result.action !== 'spawned') return result
  // the persona is up, so the notice that says so is posted now.
  if (diagnosis.notice !== undefined) sendPersonaNotice(key, diagnosis.notice)
  // ErrJsonlMissing supplies no authoritative history-loss verdict.
  return {
    key,
    action: 'fresh-after-inconclusive-amnesia',
  }
}

/** A covered reconnect's handoff to the launch policy: the reuse's answer, and whether its call was made. */
interface CoveredReuseHandoff {
  readonly reused: ReuseSpawnResult
  readonly attempted: boolean
}

/**
 * The same definite no-transcript step as the collision ladder, under
 * reconnect ownership. `rowAgent` is the Agent reading of the row the
 * refused `resume` was decided on, when this run made that decision.
 */
async function reuseCoveredWithoutTranscript(
  key: string,
  error: AgentDirectorError,
  state: string,
  ready: () => boolean,
  isStartup: boolean,
  rowAgent?: RowAgentKind,
): Promise<CoveredReuseHandoff | undefined> {
  if (!ready() || !AGENT_DIRECTOR_DEAD_STATES.has(state)) return undefined
  const config = configuredDeliveryConfig(), persona = config?.personas.find(p => p.key === key)
  if (!config || !persona || !isSupportedPersona(persona)) return undefined
  console.error(`[slack] spawnForPersona: ${describeAgentDirectorFailure(error)} on resume for ${personaRef(persona)} — a reuse spawn of the same id follows; nothing is deleted`)
  let attempted = false
  const reused = await noTranscriptReuse(persona, config, error, {
    isStartup, lastRead: latchRowStateRead(state), retiredAtStart: undefined, rowAgent,
    ready: () => ready() && !isAtCap(key, RESTART_FAILURE_CAP),
    reuse: async reuseOptions => {
      attempted = true
      return coveredReuseLaunch(key, persona, config, reuseOptions)
    },
  })
  if (attempted) settleCoveredReuse(key, persona, reused, ready)
  return { reused, attempted }
}

/**
 * The shared finished replacement under reconnect ownership, for the covered
 * reconnect's resume decision that found the paused row differs from the
 * Bot (`replacing`: `AGENT_SWITCH_WHY` or `MCP_URL_DIFFER_WHY`; its
 * Fresh-Start Line was logged by the decision): the replace step's line,
 * then one reuse spawn of the same id over the finished row, as the
 * no-transcript step's (`coveredReuseLaunch`), with no read, pause, kill or
 * sequence of its own. Undefined, with nothing called, when the reconnect no
 * longer owns the persona, the row was not read finished, or the persona is
 * no longer applied. Never throws.
 */
async function replaceCoveredRow(
  key: string,
  replacing: string,
  rowAgent: RowAgentKind,
  state: string,
  ready: () => boolean,
  isStartup: boolean,
): Promise<CoveredReuseHandoff | undefined> {
  if (!ready() || isAtCap(key, RESTART_FAILURE_CAP) || !AGENT_DIRECTOR_DEAD_STATES.has(state)) return undefined
  const config = configuredDeliveryConfig(), persona = config?.personas.find(p => p.key === key)
  if (!config || !persona || !isSupportedPersona(persona)) return undefined
  const lastRead = latchRowStateRead(state)
  console.error(replacingFinishedRowLine(personaRef(persona), replacing, lastRead))
  const reused = await coveredReuseLaunch(key, persona, config, { isStartup, lastRead, retiredAtStart: undefined, rowAgent })
  settleCoveredReuse(key, persona, reused, ready)
  return { reused, attempted: true }
}

/**
 * A covered reconnect's one reuse spawn of the persona's own id, as a launch
 * attempt registered as its launch in flight: a collision arms the
 * collision cause and answers `retrying`; any other answer is the reuse's,
 * `retrying` when the attempt armed the retry timer. Never throws.
 */
async function coveredReuseLaunch(key: string, persona: Persona, config: PersonaConfig, reuseOptions: ReuseSpawnOptions): Promise<SpawnPersonaResult> {
  const previousLaunch = inFlightLaunches.get(key)
  const launch = runInAttempt(key, 'launch', async (attempt): Promise<SpawnPersonaResult> => {
    const reused = await reuseSpawnForPersona(persona, config, reuseOptions)
    if (isReuseSpawnCollided(reused)) {
      reportReuseCollisionAtSite(key)
      return { key, action: SPAWN_ACTION_RETRYING }
    }
    return retryingWhenArmed(reused, attempt)
  })
  inFlightLaunches.set(key, launch)
  try { return await launch } finally {
    if (inFlightLaunches.get(key) === launch) {
      if (previousLaunch) inFlightLaunches.set(key, previousLaunch)
      else { inFlightLaunches.delete(key); cancelledLaunchWaits.delete(key) }
    }
  }
}

/** Count a covered reconnect's attempted reuse once, and give a counted DIRECTORY its ordinary restart. Never throws. */
function settleCoveredReuse(key: string, persona: Persona, reused: ReuseSpawnResult, ready: () => boolean): void {
  if (isReuseSpawnCollided(reused)) return
  countLaunchOutsideRestartWork(key, personaRef(persona), reused, '[slack] covered reconnect:')
  // LAUNCH FAILURE already armed pending-only. A counted DIRECTORY (or
  // absent retry sink) uses the ordinary configured restart/backoff gate.
  if (sequenceLaunchCounted(reused) && !reused.pendingOnlyArmed && !isAtCap(key, RESTART_FAILURE_CAP) && ready()) {
    scheduleRestart(key, persona.working_directory)
  }
}

/**
 * Covered recovery is not a Launch. Compare the row already read before
 * its conditional pause: a known switch waits, an unreadable Agent uses
 * the ordinary defer line, and only a match permits the pause. The later
 * resume decision still compares its own finished row independently.
 */
export function coveredPauseStepOf(persona: Persona, row: GetResult): CoveredPauseDecision {
  const ref = personaRef(persona)
  const { agentComparison } = compareRowToPersona(row, persona, spawnHomeDir(), undefined, _configDirFs)
  if (agentComparison.kind === ROW_AGENT_DIFFERENT) {
    console.error(agentSwitchWaitingLine(ref, persona.key, agentComparison.rowAgent, agentComparison.configuredAgent))
    return 'restart-required'
  }
  return agentStepAt(ref, agentComparison) === 'defer' ? 'deferred' : 'ready'
}

/** The covered reconnect's resume decision (`coveredResumeStepOf`). */
export type CoveredResumeStep =
  | { readonly kind: typeof COVERED_RESUME_RESUMED; readonly rowAgent: RowAgentKind }
  | { readonly kind: typeof COVERED_RESUME_REPLACEMENT; readonly replacing: string; readonly rowAgent: RowAgentKind }
  | { readonly kind: typeof COVERED_RESUME_DEFERRED }

/**
 * The covered reconnect's resume decision on the fresh finished same-session
 * row it read after its pause (`row`), against the persona applied now and
 * the running server settings (`running`, the delivery configuration), with
 * no read of its own: the Agent step (`agentStepAt`: a different Row Agent
 * is replaced, one that cannot be read defers, each with its one line),
 * then, for a matching Agent whose profile compares it, the Bot MCP URL
 * (missing, different, or not compared for want of `running`: one
 * Fresh-Start Line and a replacement); otherwise the resume.
 */
export function coveredResumeStepOf(persona: Persona, row: GetResult, running: BotMcpUrlComparisonContext | undefined): CoveredResumeStep {
  const ref = personaRef(persona)
  const comparison = compareRowToPersona(row, persona, spawnHomeDir(), undefined, _configDirFs, running)
  const rowAgent = comparison.agentComparison.kind
  switch (agentStepAt(ref, comparison.agentComparison)) {
    case 'replace':
      return { kind: COVERED_RESUME_REPLACEMENT, replacing: AGENT_SWITCH_WHY, rowAgent }
    case 'defer':
      return { kind: COVERED_RESUME_DEFERRED }
    case 'match':
      break
  }
  if (mcpUrlDiffers(comparison)) {
    console.error(mcpUrlFreshStartLine(ref))
    return { kind: COVERED_RESUME_REPLACEMENT, replacing: MCP_URL_DIFFER_WHY, rowAgent }
  }
  return { kind: COVERED_RESUME_RESUMED, rowAgent }
}

// ---------------------------------------------------------------------------
// The replace step
// ---------------------------------------------------------------------------

/**
 * One run of the collision ladder's get-then-act for a persona
 * (`ladderGetThenAct`), carried by every step that can enter it again: the
 * replace step's reuse collision re-runs it once, and so
 * does a later plain spawn's collision (`plainSpawnCollisionAtLadder`).
 */
interface LadderRun {
  readonly persona: Persona
  readonly config: PersonaConfig
  /** Whether the launch is part of the start pass (startup-errors entries are written only then). */
  readonly isStartup: boolean
  readonly ref: string
  /** The hooks of the `spawnForPersona` call that started the ladder. */
  readonly hooks: LaunchHooks | undefined
  /**
   * True in the one re-run of get-then-act that a reuse collision gives
   * a reuse collision there is the second one, which
   * re-runs nothing. A retired key's first launch is a reuse, so the
   * get-then-act its collision enters is that re-run (`retiredKeyFirstLaunch`).
   * Neither the re-run after `reuseFinishedRow`'s collision nor the retired
   * key's first launch's get-then-act carries dead evidence:
   * a retired key's first launch starts a new life, which no verdict saw.
   */
  readonly reuseCollisionRerun: boolean
  /**
   * True in the one re-run of get-then-act that a plain spawn's collision
   * gives: the collision of a plain spawn made inside
   * get-then-act (the retry spawn after the collision `get` found no row, or
   * the spawn after `resume` found none) re-runs it once; a plain spawn's
   * collision there re-runs nothing, arms the retry timer and answers
   * `retrying` (`plainSpawnCollisionAtLadder`). The first spawn's collision
   * enters get-then-act itself, as no re-run. Kept apart from
   * `reuseCollisionRerun`, so each kind of collision gets its own one re-run.
   */
  readonly plainSpawnCollisionRerun: boolean
  /**
   * The escalate-dead verdict the restart path carried into this launch
   * (`spawnForPersona`'s `deadEvidence`), kept for the run
   * until a read or an answer voids it (dead evidence covers one life,
   * `voidDeadEvidence`): from then on the run carries
   * `CARRIED_DEAD_EVIDENCE_NONE`, as it does when none was carried. The
   * re-runs of get-then-act after a reuse collision (a retired key's first
   * launch's included), after a plain spawn's collision following the
   * collision `get`'s `ErrSpawnNotFound`, and after `resume`'s
   * `ErrSpawnNotFound` carry none.
   */
  readonly carriedDeadEvidence: CarriedDeadEvidence
  /**
   * The installed retired-key store's reading of the key and its record
   * generation at the ladder's launch decision (`retiredKeyAttemptStartOf`,
   *), taken once when the ladder starts and kept for the run:
   * every reuse spawn the ladder makes, and every live-row sequence it
   * starts, compares against it, so a key recorded after the ladder started
   * gets no mark from a reuse the ladder makes under its old declaration.
   */
  readonly retiredAtStart: RetiredKeyAttemptStart
}

/**
 * The dead evidence a ladder path hands `resumeOrFreshSpawn`: the path holds dead evidence when its own cause (`own`) is dead
 * evidence or the verdict the restart path carried in (`carriedIn`) is,
 * within the same recovery attempt. Answers the one that is dead evidence,
 * the path's own first; with neither, the path's own cause, or the carried
 * verdict when the path has none. Evidence covers one life: when the state
 * the path hands on is finished (`ended`, `missing` or no row),
 * `resumeOrFreshSpawn` voids what this answers (`voidDeadEvidence`), and a
 * carried verdict a reconnect's `row-not-interactive` voided is no longer
 * on the run. Pure.
 */
function heldDeadEvidence(own: CarriedDeadEvidence, carriedIn: CarriedDeadEvidence): CarriedDeadEvidence {
  if (isDeadEvidence(own.source)) return own
  if (isDeadEvidence(carriedIn.source)) return carriedIn
  return own.source === DEAD_EVIDENCE_NONE ? carriedIn : own
}

/** A ladder run and the dead evidence its path holds, as `voidDeadEvidence` answers them. */
interface HeldDeadEvidence {
  readonly run: LadderRun
  readonly deadEvidence: CarriedDeadEvidence
}

/**
 * Void the dead evidence a collision ladder path holds (dead
 * evidence covers one life): `held` is the evidence the path hands on (its
 * own cause or the carried verdict, `heldDeadEvidence`), and
 * `run.carriedDeadEvidence` the verdict the restart path carried in. Each of
 * them that is dead evidence is void for the rest of the attempt: one line
 * for each (`deadEvidenceVoidedLine`, naming `voidedBy`, the read or the
 * answer that voided it), and the answer holds none of it: `deadEvidence`
 * `CARRIED_DEAD_EVIDENCE_NONE`, and the run with `carriedDeadEvidence`
 * `CARRIED_DEAD_EVIDENCE_NONE`, so every later step of the attempt, a re-run
 * of get-then-act included, holds none. Evidence that is not dead evidence
 * is answered as it is, with no line. Never throws.
 */
function voidDeadEvidence(run: LadderRun, held: CarriedDeadEvidence, voidedBy: string): HeldDeadEvidence {
  const carried = run.carriedDeadEvidence
  const heldVoided = isDeadEvidence(held.source)
  const carriedVoided = isDeadEvidence(carried.source)
  if (!heldVoided && !carriedVoided) return { run, deadEvidence: held }
  if (heldVoided) console.error(deadEvidenceVoidedLine(run.ref, held, voidedBy))
  if (carriedVoided && !(heldVoided && carried.source === held.source)) {
    console.error(deadEvidenceVoidedLine(run.ref, carried, voidedBy))
  }
  return {
    run: carriedVoided ? { ...run, carriedDeadEvidence: CARRIED_DEAD_EVIDENCE_NONE } : run,
    deadEvidence: heldVoided ? CARRIED_DEAD_EVIDENCE_NONE : held,
  }
}

/**
 * The row state a dead-session route hands `resumeOrFreshSpawn` as the
 * state last read: a cause that is a row read
 * passes what it read, no row for `row-absent` and the state read for
 * `row-read-finished` (`finishedState`), never the earlier live read; any
 * other cause passes `liveRead`, the route's own last read.
 */
function deadSessionLastRead(cause: DeadSessionCause, finishedState: string | undefined, liveRead: LatchRowState): LatchRowState {
  if (cause === DEAD_SESSION_CAUSE_ROW_ABSENT) return LATCH_ROW_STATE_NO_ROW
  if (cause === DEAD_SESSION_CAUSE_ROW_READ_FINISHED && finishedState !== undefined) return latchRowStateRead(finishedState)
  return liveRead
}

/**
 * A dead-session route of the collision ladder's `waiting` or `working`
 * branch for persona `run.persona`'s row read
 * `state`: one line naming the route's own `cause` and whether the path
 * holds dead evidence (`deadSessionRouteLine`), then resume/fresh-spawn with
 * the find-missing run before its `resume` (`reconcileMissingFirst`), on
 * every such route and for every cause, dead evidence or not. It hands on
 * the state its cause last read (`deadSessionLastRead`; `liveRead` for a
 * cause that is no row read) and the dead evidence the path holds
 * (`heldDeadEvidence`). Dead evidence covers one life: a
 * cause that read the row finished or gone (`row-read-finished`,
 * `row-absent`) hands on a finished state, so `resumeOrFreshSpawn` voids the
 * evidence the path holds; and a reconnect that answered
 * `row-not-interactive` voids the verdict the restart path carried in here,
 * before the call, whatever route carried it (`voidDeadEvidence`; HO §2
 * mapping row 20). The route's line says what the path then holds. Adds no
 * kill, delete or launch of its own.
 */
function deadSessionRoute(
  run: LadderRun,
  held: HeldReading,
  state: string,
  cause: DeadSessionCause,
  finishedState: string | undefined,
  liveRead: LatchRowState,
): Promise<SpawnPersonaResult> {
  const own = carriedDeadEvidenceOf(cause)
  const lastRead = deadSessionLastRead(cause, finishedState, liveRead)
  const lastReadBy = cause === DEAD_SESSION_CAUSE_ROW_ABSENT || cause === DEAD_SESSION_CAUSE_ROW_READ_FINISHED
    ? deadEvidenceReadByCause(cause)
    : DEAD_EVIDENCE_READ_BY_PATH
  const notInteractive = cause === DEAD_SESSION_CAUSE_ROW_NOT_INTERACTIVE && isDeadEvidence(run.carriedDeadEvidence.source)
  const voidedBy = notInteractive
    ? DEAD_EVIDENCE_VOIDED_BY_ROW_NOT_INTERACTIVE
    : lastReadIsFinished(lastRead)
      ? deadEvidenceVoidingRead(lastReadBy, lastRead)
      : undefined
  console.error(deadSessionRouteLine(run.ref, state, own, run.carriedDeadEvidence, voidedBy))
  // `row-not-interactive` voids the carried verdict for the
  // rest of the attempt; the route's own cause is no dead evidence either.
  const routed = notInteractive ? voidDeadEvidence(run, CARRIED_DEAD_EVIDENCE_NONE, DEAD_EVIDENCE_VOIDED_BY_ROW_NOT_INTERACTIVE).run : run
  return resumeOrFreshSpawn(routed, held, {
    reconcileMissingFirst: true,
    lastRead,
    lastReadBy,
    deadEvidence: heldDeadEvidence(own, routed.carriedDeadEvidence),
  })
}

/**
 * Whether the row state a ladder site last read is finished for the replace
 * step: `ended`, `missing` or no row. Every other state is live, `pending`
 * and an unreadable state included.
 */
function lastReadIsFinished(lastRead: LatchRowState): boolean {
  if (lastRead.kind === LATCH_ROW_STATE_KIND_NO_ROW) return true
  return lastRead.kind === LATCH_ROW_STATE_KIND_READ && AGENT_DIRECTOR_DEAD_STATES.has(lastRead.state)
}

/** The live-row sequence's seed state for a live row last read as `lastRead` (an unreadable state is seeded as such, a live state CSCB does not know). */
function sequenceSeedState(lastRead: LatchRowState): string {
  return lastRead.kind === LATCH_ROW_STATE_KIND_READ ? lastRead.state : LATCH_ROW_STATE_KIND_UNREADABLE
}

/**
 * The collision ladder's answer to the start entry's answer `startAnswer`:
 * `held` for a persona held on `ErrInvalidFlags`,
 * `sequence-waiting` for any other.
 */
function sequenceStartAction(startAnswer: string): 'held' | 'sequence-waiting' {
  return startAnswer === LIVE_ROW_START_HELD ? 'held' : 'sequence-waiting'
}

/**
 * What held back a `sequence-waiting` answered for the start entry's answer
 * `startAnswer` on `instanceId`: an old-life wait running on
 * the id (the start entry armed the persona's timer), else a live-row
 * sequence. Never throws.
 */
function sequenceStartWaitingCause(startAnswer: string, instanceId: string): SequenceWaitingCause {
  return startAnswer === LIVE_ROW_START_ALREADY_RUNNING && liveRowSequenceRegistry?.isNoLaunchRunning(instanceId) === true
    ? SEQUENCE_WAITING_CAUSE_OLD_LIFE_HOLD
    : SEQUENCE_WAITING_CAUSE_LIVE_ROW_SEQUENCE
}

/**
 * One start of the live-row sequence for a collision ladder site's
 * live row of persona `run.persona`, through the start entry
 * (`startLiveRowSequence`): seeded with `lastRead`, entry at step 1, the
 * conversation kept when `keepsConversation`, the request's retired-key flag
 * `retiredKey` (the start entry sets it anyway while the key is recorded,
 *), the ladder's retired-key reading at its start
 * (`run.retiredAtStart`; absent for the pending-row step's
 * read-and-step entry, which holds no ladder, so the start entry reads the
 * store then), ending in a launch, alert context `recovery`. Answers the
 * start entry's answer and the ladder's action for it
 * (`sequenceStartAction`). Never throws.
 */
function startRecoverySequence(
  run: Pick<LadderRun, 'persona' | 'ref'> & { readonly retiredAtStart?: RetiredKeyAttemptStart },
  lastRead: LatchRowState,
  keepsConversation: boolean,
  retiredKey: boolean,
  tagUpgrade = false,
): { startAnswer: LiveRowSequenceStartEntryAnswer; action: 'held' | 'sequence-waiting'; result: SpawnPersonaResult } {
  const { persona, ref } = run
  const { key } = persona
  const startAnswer = startLiveRowSequence({
    key,
    ref,
    instanceId: personaInstanceId(key),
    lastReadState: sequenceSeedState(lastRead),
    entryStep: LIVE_ROW_SEQUENCE_ENTRY_KILL,
    keepsConversation,
    retiredKey,
    tagUpgrade,
    retiredAtStart: run.retiredAtStart,
    launches: true,
    alertContext: KILL_FAILURE_CONTEXT_RECOVERY,
  })
  const action = sequenceStartAction(startAnswer)
  const result: SpawnPersonaResult =
    action === 'sequence-waiting' && sequenceStartWaitingCause(startAnswer, personaInstanceId(key)) === SEQUENCE_WAITING_CAUSE_OLD_LIFE_HOLD
      ? { key, action, sequenceWaitingCause: SEQUENCE_WAITING_CAUSE_OLD_LIFE_HOLD }
      : { key, action }
  return { startAnswer, action, result }
}

/**
 * The replace step: replace
 * persona P's row `cscb_<key>` at a collision ladder site whose row cannot be
 * kept (`replacing` says why: `resume_enabled` false, a `cwd` mismatch, a
 * `config_dir` label missing or different, a retired key's old life or
 * finished row), deciding on `lastRead`, the row state the site last read:
 *   - finished (`ended`, `missing` or no row): one reuse spawn of the same id
 * (`reuseSpawnForPersona`), through the finished-row branch
 *     (`reuseFinishedRow`), whose collision re-runs get-then-act once; with
 *     no row it is an ordinary fresh spawn, and for a retired key its
 * success sets the "new life has begun" mark;
 *   - live (every other state, `pending` and an unreadable state included):
 * the live-row sequence, started through the start entry
 *     (`startLiveRowSequence`) with the state last read as its seed, entry
 *     at step 1, the conversation not kept, the request's retired-key flag
 *     `retiredKey` (when not given, whether the installed store has the key
 * recorded now, `retiredKeyReadingOf`), ending in a launch,
 *     alert context `recovery`; the sequence decides its step-6
 *     launch itself, a reuse spawn of the same id for each of these reasons.
 *     No other call is made, and the answer is `sequence-waiting` whatever
 *     the start entry answers (`started`, `already-running`, `closed`,
 *     `not-installed`), each with its own line from the start entry or the
 *     registry, except `held` (the persona is held on `ErrInvalidFlags`,
 *), which answers `held`; nothing is counted.
 * The step never deletes, never kills and never launches over a live row.
 * `resumeOrFreshSpawn`'s replacements reach it through
 * `replaceAtResumeSite`, so a dead-session path's earlier live read starts
 * the sequence here only when that path holds dead evidence. Never throws.
 */
async function replacePersonaRow(
  run: LadderRun,
  lastRead: LatchRowState,
  replacing: string,
  retiredKey?: boolean,
  rowAgent?: RowAgentKind,
): Promise<SpawnPersonaResult> {
  const { persona, config, isStartup, ref } = run
  const { key } = persona
  if (lastReadIsFinished(lastRead)) {
    console.error(replacingFinishedRowLine(ref, replacing, lastRead))
    return reuseFinishedRow(run, REUSE_SPAWN_WHAT, () =>
      reuseSpawnForPersona(persona, config, { isStartup, lastRead, retiredAtStart: run.retiredAtStart, rowAgent }),
    )
  }
  const retired = retiredKey ?? retiredKeyReadingOf(key).recorded
  const { startAnswer, action, result } = startRecoverySequence(run, lastRead, false, retired, replacing === TAG_UPGRADE_WHY)
  console.error(
    `[slack] spawnForPersona: replacing the row of ${ref} (${replacing}; last read ${describeLatchRowState(lastRead)}): a live row goes through the live-row sequence first${retired ? ' (its key is retired)' : ''}, which ends in a reuse spawn of the same id; start answered ${startAnswer} — answering ${action}; no other call, nothing counted (${retired ? '' : ''})`,
  )
  return result
}

/** The replace step's line for a row last read finished (`replacing` says why): its reuse spawn of the same id follows. Pure. */
function replacingFinishedRowLine(ref: string, replacing: string, lastRead: LatchRowState): string {
  return `[slack] spawnForPersona: replacing the row of ${ref} (${replacing}; last read ${describeLatchRowState(lastRead)}): a reuse spawn of the same id; nothing is deleted`
}

/**
 * The replace step's finished-row branch: `reuse`
 * makes the one reuse spawn of persona `run.persona`'s id (the replace
 * step's, or the no-transcript step's after a `resume`, `noTranscriptReuse`;
 * `what` names it in the lines), and its answer is the result, except a
 * collision (`ErrInstanceIdCollision`: the row turned live), which launched
 * nothing:
 *   - the first collision re-runs get-then-act once (`ladderGetThenAct`,
 *     marked as the re-run): its collision `get` reads the row and its
 *     branches decide again. The re-run carries no dead evidence, whichever
 * caller made the reuse (dead evidence covers one life):
 *     a verdict the restart path carried in is void, with its line
 *     (`voidDeadEvidence`), and only a GONE the re-run meets on the life it
 *     reads is evidence there;
 *   - a collision in that re-run (any second collision) makes no further
 *     call, arms the persona's retry timer with the collision cause
 *     (`reportReuseCollisionAtSite`, so the attempt records it) and answers
 * `retrying`: no notice, no `spawn-failed` entry,
 * nothing counted.
 * Never throws.
 */
async function reuseFinishedRow(
  run: LadderRun,
  what: string,
  reuse: () => Promise<ReuseSpawnResult>,
): Promise<SpawnPersonaResult> {
  const { key } = run.persona
  const { ref } = run
  const reused = await reuse()
  if (!isReuseSpawnCollided(reused)) return reused
  if (!run.reuseCollisionRerun) {
    console.error(
      `[slack] spawnForPersona: the ${what} of ${ref} collided with a live row — nothing launched; re-running get-then-act once`,
    )
    // the re-run carries no dead evidence; a GONE it meets on
    // the life its collision `get` reads is its own.
    const voided = voidDeadEvidence(run, CARRIED_DEAD_EVIDENCE_NONE, DEAD_EVIDENCE_VOIDED_BY_REUSE_COLLISION_RERUN)
    return ladderGetThenAct({ ...voided.run, reuseCollisionRerun: true })
  }
  // a second collision; P is re-evaluated at its
  // next tick or retry, so its retry timer is armed with the collision cause.
  const armed = reportReuseCollisionAtSite(key)
  console.error(
    `[slack] spawnForPersona: the ${what} of ${ref} collided with a live row again, in the re-run of get-then-act — nothing launched; answering retrying, no spawn-failure notice, nothing counted; the retry timer ${armed ? 'is armed' : 'could not be armed'} (cause=${UNAVAILABLE_RETRY_CAUSE_COLLISION})`,
  )
  return { key, action: SPAWN_ACTION_RETRYING }
}

/**
 * The line of a plain spawn's collision inside the collision ladder's
 * get-then-act, for the spawn `what` of
 * persona `ref`: with `rerun` the collision re-runs get-then-act once;
 * otherwise it met the one re-run already, and the retry timer was armed
 * (`armed`) or could not be.
 */
export function plainSpawnCollisionLine(what: string, ref: string, rerun: boolean, armed: boolean): string {
  const outcome = rerun
    ? 're-running get-then-act once'
    : `this is the re-run of get-then-act it gave — answering retrying; the retry timer ${armed ? 'is armed' : 'could not be armed'} (cause=${UNAVAILABLE_RETRY_CAUSE_COLLISION})`
  return `[slack] spawnForPersona: the ${what} of ${ref} collided with a live row — nothing launched, no spawn-failure notice, nothing counted; ${outcome}`
}

/**
 * The collision row of a plain spawn made inside the collision ladder's
 * get-then-act: the retry spawn after the
 * collision `get` answered `ErrSpawnNotFound`, or the spawn after `resume`'s
 * `ErrSpawnNotFound` (`resumeOrFreshSpawn`). The row turned live since the
 * read that found none, so nothing was launched:
 *   - the first such collision in the attempt re-runs get-then-act once
 *     (`ladderGetThenAct`, marked as that re-run,
 *     `run.plainSpawnCollisionRerun`): its collision `get` reads the row and
 *     its branches decide again;
 *   - a plain spawn's collision in that re-run makes no further call, arms
 *     the persona's retry timer with the collision cause, as a reuse spawn's
 *     second collision does (`reportReuseCollisionAtSite`, so the attempt
 * records it), and answers `retrying`.
 * One line either way (`plainSpawnCollisionLine`). Never the spawn-failure
 * notice and never counted. Both callers read the row gone before the spawn
 * (the collision `get`'s or `resume`'s `ErrSpawnNotFound`), which voided the
 * path's dead evidence, so `run` and the re-run carry none.
 * Never throws.
 */
function plainSpawnCollisionAtLadder(run: LadderRun, what: string): Promise<SpawnPersonaResult> {
  const { key } = run.persona
  if (!run.plainSpawnCollisionRerun) {
    console.error(plainSpawnCollisionLine(what, run.ref, true, false))
    return ladderGetThenAct({ ...run, plainSpawnCollisionRerun: true })
  }
  const armed = reportReuseCollisionAtSite(key)
  console.error(plainSpawnCollisionLine(what, run.ref, false, armed))
  return Promise.resolve({ key, action: SPAWN_ACTION_RETRYING })
}

/**
 * Recover a collided spawn whose live session cannot be reached: resume-first
 * (preserves session history) when resume_enabled. The `resume` and its
 * outcomes follow the contract table through the one `resume` outcome
 * handler that both `resume` sites use (`resumeAtSite`; the other site is
 * the live-row sequence's launch entry, `launchForLiveRowSequence`), each
 * outcome decided by class (`src/ad-error-class.ts`), row by row:
 *   - success: `resumed`, then the after-launch step (`afterLaunchSucceeded`);
 *   - ErrNoSessionId / ErrJsonlMissing / ErrJsonlNeverWritten → the
 * no-transcript step (`noTranscriptReuse`):
 *     after ErrJsonlMissing the lost-transcript diagnosis, then one reuse
 *     spawn of the same id through the replace step's finished-row branch
 *     (`reuseFinishedRow`), with nothing deleted;
 * - ErrSpawnNotResumable → the not-resumable step (below);
 *   - ErrSpawnNotFound → one plain spawn of `cscb_<key>` from
 * `buildSpawnParams` (no reuse flag), which makes
 * agent-director's pre-spawn scan (HO rev 15), with no
 *     spawn-failure notice for the ErrSpawnNotFound itself; the spawn takes
 * whole table through the one plain-spawn outcome handler
 *     (`plainSpawnOutcomeAt`): its collision re-runs get-then-act once
 *     (`plainSpawnCollisionAtLadder`), its CONFLICT latches with the refused
 *     operation "plain spawn", its `ErrTmuxSessionCreate` is counted;
 *   - every other outcome → `resumeFailedAt`: a CONFLICT latches (below),
 *     never a kill; UNAVAILABLE (the launch-timeout forms included) and
 *     ENVIRONMENT take the refusal rows, and nothing assumes the row was
 *     restored, since a failed `resume`'s restore is conditional (HO rev 28);
 *     an UNAVAILABLE outcome is followed by one `get`, whose row decides
 * with no launch in the attempt (`afterLaunchUnavailable`
 *); an `ErrTmuxSessionCreate` is one
 *     counted launch failure that kills nothing, makes no spawn in its place
 *     and arms the persona's retry timer at once in pending-only mode, so
 * that the retry's read of the row decides (HO rev 28); the
 *     DIRECTORY errors give `cwd-unreachable` (raised by the wrapper),
 *     counted; ErrInvalidFlags takes the version re-check, then
 *     UNCLASSIFIED (below); UNUSABLE NAME, CONFIG and UNCLASSIFIED are
 * ; a collision arms the collision cause and answers
 *     `retrying`, never the spawn-failure notice (`resumeCollisionAt`,
 *).
 * These two are the handler's only sites: a refused `resume` is not retried
 * anywhere else.
 *
 * no `resume` is made once the persona's last
 * `UNREPORTED_RESUME_FALLBACK_AFTER` resumes in a row ended before their row
 * reported in (`settleResumeOnRead`): one line
 * (`unreportedResumeFallbackLine`), then one reuse spawn of the same id
 * through the replace step's finished-row branch (`reuseFinishedRow`), with
 * nothing deleted, after the retired-key, `resume_enabled` and `config_dir`
 * steps.
 *
 * `opts.lastRead` is the row state the caller last read, which the replace
 * step decides on: the `ended`/`missing` branch's collision
 * `get` (a finished row); a dead-session path's (`reconcileMissingFirst`)
 * collision `get` or working-row wait's last read, a live row unless its
 * cause is a row read (no row for `row-absent`, the state read for
 * `row-read-finished`, `deadSessionLastRead`); the prompt-row recovery's
 * re-read, which read it finished.
 *
 * `opts.deadEvidence` is the dead evidence the path holds (
 * `heldDeadEvidence`): its own `dead-session` cause, or the escalate-dead
 * verdict the restart path carried in, whichever is dead evidence;
 * `CARRIED_DEAD_EVIDENCE_NONE` when not given. Only a GONE-based cause or
 * verdict is dead evidence; `row-not-interactive` and the row reads never
 * are. The not-resumable step and the replacements decide on it, and their
 * lines name it.
 *
 * Dead evidence covers one life: once the path has read
 * the row `ended`, `missing` or gone, the evidence it holds, its own or
 * carried in, is void for the rest of the attempt (`voidDeadEvidence`: one
 * line per voided piece, `deadEvidenceVoidedLine`, and the run carries none
 * into any re-run of get-then-act). This gate voids it when:
 *   - `opts.lastRead` is finished (`ended`, `missing` or no row; the read is
 *     named by `opts.lastReadBy`): the collision `get`'s `ended`/`missing`
 *     branch, a dead-session route whose cause is a row read (`row-absent`,
 *     `row-read-finished`), the prompt-row action's re-read;
 * - with `reconcileMissingFirst`, the `get` makes of P's own row
 *     after the path's own find-missing run reads it `ended`, `missing` or
 *     gone, before the `resume` (the run's listing itself voids nothing);
 *     that read also becomes the path's state last read, which the latch
 *     state and the replacement steps below use;
 * - `resume` answers `ErrSpawnNotFound`: the plain spawn after
 *     it, and any get-then-act its collision runs, hold none.
 * Evidence that is not dead evidence passes through as it is. With the
 * evidence voided, `ErrSpawnNotResumable` followed by a re-read in a live
 * state other than `pending` is the lost race, and a replacement decides on
 * the state last read as for a path with no evidence. A GONE the path meets
 * after the read, on the life it then reads live, is new evidence of that
 * life, and is kept.
 *
 * The no-transcript step's reuse spawn has outcomes
 * (`reuseSpawnFailedAt`); its collision (`ErrInstanceIdCollision`: the row
 * is live again) takes the finished-row branch's one get-then-act re-run,
 * and a second collision arms the collision cause and answers
 * `retrying`, uncounted (`reuseFinishedRow`).
 * This is the `ended`/`missing` state handling, extracted so the
 * dead-session fallback in the `waiting`/`working` branches reuses the
 * exact same decision logic instead of inventing its own.
 *
 * A retired key: while the installed retired-key store has
 * the key recorded, marked or not (`retiredKeyReadingOf`), this never calls
 * `resume`, on every path into it: the ladder's finished branch, the
 * dead-session routes from `waiting` and from `working`, and the prompt-row
 * recovery's finished re-read (`launchOnPromptRow`). The
 * reconcile-missing-first sweep and the unresolvable-directory deferral
 * come first, as for any key; then the store is read again (a key recorded
 * during the sweep's await included) and, for a recorded key, in place of
 * the `resume_enabled`, the `config_dir`, the Start Values and the `resume`
 * steps, one reuse spawn of the same id is made first, whatever row the
 * path last read (`retiredKeyAtResumeSite`): a finished row or no row gets its new life
 * (`fresh-retired`, the mark set); a live row makes it collide,
 * and the re-run of get-then-act reads the row, sending an old life (no
 * mark) through the live-row sequence with the retired-key flag and
 * handling a new life (mark set) as any live row. A key that is not
 * recorded takes the `resume_enabled`, `config_dir`, Start Values and
 * `resume` steps below; the read made before the sweep decides only the
 * `resume_enabled` false step, which a key not recorded then takes at once.
 *
 * `resume_enabled: false`: the row is not resumed; it is
 * replaced through the resume site's replacement (`replaceAtResumeSite`),
 * nothing deleted: a row last read finished gets a reuse spawn of the same
 * id; a row last read live goes through the live-row sequence first only
 * when the path holds dead evidence, and is otherwise read again first, the
 * fresh state deciding.
 *
 * `config_dir` guard, : before the
 * `resume` call (after the reconcile-missing-first sweep), the row's
 * `config_dir` label — captured by the collision `get` when the ladder
 * started — is compared with the persona's current effective
 * claude_config_dir through `compareRowToPersona`. On a mismatch or a
 * missing label it does not resume, because agent-director's `ResumeParams`
 * carries only the instance ID and a resume keeps the old
 * `CLAUDE_CONFIG_DIR`: the row is replaced as for `resume_enabled: false`
 * (`replaceAtResumeSite`), by a reuse spawn of the same id (a fresh conversation
 * in the same AD life),
 * after the live-row sequence for a live row; no row is deleted. The old
 * history stays in the old directory as a prior session in the same life. No
 * transcript was lost, so no JSONL diagnosis or amnesia action runs. A
 * directory that cannot be resolved keeps the row and answers `deferred`
 * with no call.
 *
 * Agent step: after the `resume_enabled` false, retired-key and missing
 * `tag_prompt` steps and before every step that applies only to a matching
 * Agent, the row's own `agent` is compared with the persona's
 * (`compareRowToPersona`, `compareRowAgent`). An identifiable Row Agent
 * that differs, supported or not, is not resumed: one Fresh-Start Line
 * (`agentSwitchFreshStartLine`, naming the old Agent only when supported),
 * then the row is replaced (`replaceAtResumeSite`, `AGENT_SWITCH_WHY`),
 * whose reuse spawn names the persona's Agent, with no session-id
 * exemption. A missing, non-string or empty `agent` is neither resumed nor
 * replaced: one line (`agentUnreadableDeferLine`) and `deferred`, uncounted,
 * with no read, timer or notice; a later reading decides.
 *
 * Bot MCP URL step: the last check before the `resume`, for a matching
 * Agent whose profile starts a new conversation on a Bot MCP URL change: a
 * row whose `mcp_url` label is missing or differs from the running server's
 * Bot MCP URL's is not resumed, whatever its session id: one Fresh-Start
 * Line (`mcpUrlFreshStartLine`), then the replacement with
 * `MCP_URL_DIFFER_WHY`. Any other Agent's row is unaffected by the label.
 *
 * Start Values guard: after the `resume_enabled` false, retired-key,
 * missing `tag_prompt`, Agent, `config_dir` and
 * repeated-unreported-resume steps, each of which keeps precedence and
 * logs no Fresh-Start Line but its own. A `resume` replays the row's stored start
 * arguments, so a row whose `session_id` is non-empty and whose Start
 * Labels differ from the persona's `model` or `effort` (the same
 * `compareRowToPersona` result's `startValuesDiffering`) is not resumed: one
 * Fresh-Start Line (`freshStartLine`), then the row is replaced exactly as
 * for a `config_dir` mismatch (`replaceAtResumeSite`, `<why>`
 * `START_VALUES_DIFFER_WHY`), whose own lines follow; it answers and counts
 * as that replacement does, with no lost-transcript diagnosis. A row with
 * an empty or absent `session_id` holds no conversation: it skips the
 * check and takes the `resume`, with no Fresh-Start Line.
 *
 * `ErrSpawnNotResumable` is never by itself a reason to kill
 * and replace, and it is no reuse site. The not-resumable step
 * (`spawnNotResumableAtLadder`) re-reads the row once through the shared
 * own-row read (`notResumableStep`, so a `provenance_conflict` note
 * latches) and decides on the re-read (`decideNotResumable`):
 *   - the read latched the persona: `latched`, nothing more called;
 *   - `pending`, a launch in progress: nothing counted or posted, and no
 *     live-row sequence of its own, whatever evidence the path holds; the
 *     row goes to the ladder's `pending` step (`ladderPendingRowStep`),
 *     whose answer is the result: a covered row is left (`no-op`, the
 *     persona's retry timer armed in pending-only mode), with no
 * kill and no launch, and a row that is not covered gets
 *     sequence through the replace step;
 *   - another known live state (`AGENT_DIRECTOR_LIVE_STATES`), on a path
 *     that holds dead evidence: one live-row
 *     sequence with the conversation kept (alert context `recovery`), which
 *     ends in `resume` when the row has a session id and the persona may
 * resume it, and the answer `sequence-waiting`;
 *   - another live state with no dead evidence, a state CSCB does not know
 *     (whatever evidence the path holds), `ended`, `missing`, no row, or a
 *     read refused by the shared read's own error rows (its read-error cause
 *     armed): the lost race. Nothing is killed, deleted or launched,
 *     nothing is counted or posted, the persona's retry timer is armed with
 *     the lost-race cause (`reportLostRaceAtSite`,
 *     `UNAVAILABLE_RETRY_CAUSE_LOST_RACE`), and the answer is `retrying`,
 * uncounted, so the persona is re-evaluated at its
 *     next tick or retry.
 *
 * a `resume` that answers `ErrInvalidFlags` goes through the
 * `ErrInvalidFlags` step (`classifyWithInvalidFlagsRecheck`): one immediate
 * version re-check (a stop it decides ends the process), class
 * UNCLASSIFIED, and one log line built from the classification's rendered
 * fields. Nothing is deleted, killed or launched because of it, and the
 * persona is never held (the hold is a reuse spawn's only). When the
 * re-check decides the stop, nothing is posted and the `failed` result is
 * marked `stopping`, which the restart path does not count; after any other
 * re-check answer it takes UNCLASSIFIED row: the outage
 * state's site entry (`reportUnclassifiedAtSite`) arms the persona's retry
 * timer with the UNCLASSIFIED cause and reports it to the persona's
 * unclassified-error episode, one refusal line is logged, no spawn-failure
 * notice is posted, and the `failed` result is never counted; the launch
 * answers it as `retrying` when the timer was armed (`retryingWhenArmed`).
 *
 * Every other UNCLASSIFIED outcome here ("No step
 * follows"), `ErrSystemInstallDisappeared` included, is a refusal through
 * `refusalAt`, at the resume and at each spawn after it.
 *
 * a CONFLICT at the resume, or at any
 * spawn after it, latches the persona (`conflictAt`), with the refused
 * operation "resume" (whatever its case: "this row's own id", "left over
 * from an earlier life", "no valid instance id", "a different instance id",
 * "another agent-director store", or "conflicting labels", which a stray
 * `@ad_owner` value or a duplicate label gives after "duplicate session"
 * too), "plain spawn" or, at a reuse spawn, "reuse spawn", and the row state
 * the path last read before that call: `opts.lastRead` (the caller's last
 * read: the collision `get`'s state, the working-row wait's last `status`,
 * or the prompt row's re-read) unless post-run `get` read the row
 * finished, which then replaces it, or, for the reuse after `ErrJsonlMissing`,
 * what its diagnosis `get` read. It answers `latched`: nothing is killed,
 * deleted or launched after it. An UNUSABLE NAME answer at the resume or at
 * any spawn after it latches the persona the same way, with the refused
 * operation "none" (`unusableNameAt`).
 *
 * with `reconcileMissingFirst`, a persona latched
 * once the findMissing sweep is done (a post-run `get` of its own row read
 * the latching note, or the latch answers it latched) answers `latched` with
 * one line and no `resume`, sequence or spawn.
 *
 * @param held  The newest Full Row read of the row on the way here (the
 *   collision `get`'s, or a later `get`'s a dead-session route hands in),
 *   with that `get`'s span and the bound of every reading taken in before
 *   it. A post-sweep `get` of it replaces it whole only when proven newer
 *   (`foldRowReading`): the run may have been joined, its `get` issued
 *   before `held`'s returned. Whichever row decides goes through the
 *   ladder's guards in the ladder's order: tag, then `cwd` (`cwdGuardAt`),
 *   then the retired key and `resume_enabled`.
 */
async function resumeOrFreshSpawn(
  runIn: LadderRun,
  held: HeldReading,
  opts: { reconcileMissingFirst?: boolean; lastRead: LatchRowState; lastReadBy?: string; deadEvidence?: CarriedDeadEvidence },
): Promise<SpawnPersonaResult> {
  const { persona, config, isStartup, ref } = runIn
  const { key } = persona
  const { row } = held.reading
  let { lastRead } = opts
  // dead evidence covers one life. A path whose state last
  // read is finished (`ended`, `missing` or no row) holds none from here on,
  // its own or carried in: one line per voided piece, and the run carries
  // none into any re-run of get-then-act.
  let { run, deadEvidence } = lastReadIsFinished(lastRead)
    ? voidDeadEvidence(runIn, opts.deadEvidence ?? CARRIED_DEAD_EVIDENCE_NONE, deadEvidenceVoidingRead(opts.lastReadBy ?? DEAD_EVIDENCE_READ_BY_PATH, lastRead))
    : { run: runIn, deadEvidence: opts.deadEvidence ?? CARRIED_DEAD_EVIDENCE_NONE }
  // the row that decides a launch, the collision row or a later reading
  // handed in or made after the sweep, goes through the ladder's guards in the
  // ladder's order at each exit below that resumes or replaces: its tag step,
  // then its `cwd` guard (with this site's replacement, `replaceAtResumeSite`),
  // then the retired key and `resume_enabled`.
  const cwdStepFor = (deciding: GetResult, comparison: Pick<RowPersonaComparison, 'cwdMatches' | 'cwdCheckDeferred'> & { readonly agentComparison: RowAgentComparison }) =>
    cwdGuardAt(run, deciding, comparison, () => replaceAtResumeSite(run, lastRead, CWD_MISMATCH_WHY, deadEvidence, comparison.agentComparison.kind))
  // a retired key is never resumed; its rule runs below,
  // after the sweep and the unresolvable-directory deferral, on a reading
  // taken there. This reading decides only the `resume_enabled` false step,
  // after the tag and `cwd` steps, as in the ladder.
  if (config.resume_enabled === false && !retiredKeyReadingOf(key).recorded) {
    const heldCwd = { ...compareRowCwd(row, persona), agentComparison: compareRowAgent(row.agent, persona.agent) }
    if (row.labels?.tag_prompt !== '1') return replaceAtResumeSite(run, lastRead, TAG_UPGRADE_WHY, deadEvidence, heldCwd.agentComparison.kind)
    const cwdStep = cwdStepFor(row, heldCwd)
    if (cwdStep !== undefined) return cwdStep
    return resumeDisabledAtResumeSite(run, lastRead, deadEvidence, heldCwd.agentComparison.kind)
  }

  // dead-session callers (state=waiting/working, whatever the
  // verdict's cause) arrive with a LIVE-state AD row. AD's resume verb
  // requires a terminal row (ended/missing) — otherwise ErrSpawnNotResumable.
  // Run findMissing first so AD's per-row, evidence-based sweep
  // (agent-director plan degraded-mode guard removed) can
  // move a row whose process is gone to `missing`, letting resume succeed and
  // preserve session history. It runs on every such path, for every cause,
  // dead evidence or not; only the evidence the path carries
  // differs. The ended/missing caller does NOT set reconcileMissingFirst (row
  // already terminal). A refused sweep (UNAVAILABLE, e.g.
  // ErrCallTimeout, ENVIRONMENT, ErrTmuxNotAvailable, CONFIG,
  // ErrConfigMalformed, or UNCLASSIFIED), or a refused
  // post-run `get` of the persona's own row, stops the attempt
  // before the resume: a resume of the still-live row would answer
  // ErrSpawnNotResumable. The ladder answers failed, which the launch
  // answers as `retrying` (`retryingWhenArmed`). On any other findMissing error, fall through to attempting
  // resume anyway (an ErrSpawnNotResumable then takes the not-resumable
  // step). Agent-director's findMissing verb is the reconcile, and CSCB
  // starts no tmux process (docs/engineering-guide.md,
  // "Layering: agent-director Owns tmux").
  // The row the decision compares: the newest Full Row read of it, replaced
  // whole (Agent, labels, session) by a later `get`'s only when that one is
  // proven newer; a state-only reading never replaces it.
  let compared = row
  if (opts.reconcileMissingFirst) {
    // every reading and dead evidence this path holds was taken before this
    // point: only a `get` issued after it is newer than all of them.
    const heldUntil = nextRowReadOrder()
    const postSweep: { observation?: OwnRowObservation } = {}
    const sweep = await reconcileMissingSweep(key, 'spawnForPersona: before resume', ref, {
      onOwnRowRead: (observation) => {
        postSweep.observation = observation
      },
    })
    if (sweep === FIND_MISSING_REFUSED) return { key, action: 'failed' }
    if (sweep === FIND_MISSING_LATCHED) {
      // the persona latched during the sweep (a
      // post-run `get` of its row read the latching note, or the latch
      // answers it latched): no resume, sequence or spawn follows.
      console.error(
        `[slack] spawnForPersona: ${ref} is latched after the findMissing sweep before resume — not resuming; nothing more is called for it`,
      )
      return { key, action: 'latched' }
    }
    // the post-run `get` of P's own row (made only for a row the run left in
    // `unverified_ids`, never on a memo hit) may belong to a run this path
    // joined, so it is ordered before it touches anything.
    const own = postSweep.observation
    if (own !== undefined) {
      // Its Full Row is taken in (`foldRowReading`): it replaces the compared
      // row whole, never one field of it, only when proven newer than every
      // reading `held` took in. An older or alike reading leaves `held`'s
      // deciding; one that overlapped and differs lets neither decide: the
      // existing `deferred` answer, uncounted, nothing armed, no resume or
      // replacement, and nothing voided or replaced first.
      let adopted = false
      if (own.reading !== undefined) {
        const evidence = foldRowReading(held, own.reading, persona)
        if (evidence.unordered !== undefined || evidence.reading === undefined) return { key, action: 'deferred' }
        adopted = evidence.reading === own.reading
        compared = evidence.reading.row
      }
      if (own.span.issued > heldUntil) {
        // That `get` was issued after every reading and dead evidence the path
        // holds, so its state, a row's or no row, live or finished, is the
        // path's last read: the latch state and the replacement step below act
        // on it, its live-row safeguard included. Finished or gone, it also
        // voids the path's dead evidence before the `resume`.
        if (lastReadIsFinished(own.read)) {
          const voided = voidDeadEvidence(run, deadEvidence, deadEvidenceVoidingRead(DEAD_EVIDENCE_READ_BY_POST_SWEEP_GET, own.read))
          run = voided.run
          deadEvidence = voided.deadEvidence
        }
        lastRead = own.read
      } else if (adopted && !isDeadRowState(compared.state) && lastReadIsFinished(lastRead)) {
        // a row read live, newer than the held row but not proven later than
        // the finished state the path last read: the two are never paired, so
        // neither decides: the existing `deferred` answer, as above.
        return { key, action: 'deferred' }
      }
      // An older or overlapping one leaves the path's last read and evidence
      // as they are. The run's own listing voids nothing.
    }
  }

  // a resume keeps the row's old Agent, Agent Folder, start arguments and
  // Bot MCP URL, so resume only a row whose own `agent` is the persona's and,
  // for that Agent, whose labels match the persona's current values and the
  // running server's Bot MCP URL. The row compared is the newest Full Row
  // read of it (the collision `get`'s, or a later `get`'s handed in or made
  // after the sweep); a state-only reading never stands in for its Agent,
  // labels or session.
  const comparison = compareRowToPersona(compared, persona, spawnHomeDir(), undefined, _configDirFs, config)
  const rowAgent = comparison.agentComparison.kind
  if (comparison.configDirResolved === false) return deferForUnresolvedConfigDir(persona, ref)
  // the guards in the ladder's order on the row that decides, whichever
  // reading supplied it: its tag step, then its `cwd` guard (a row in another
  // directory, or one whose directory cannot be shown, is never resumed),
  // then the retired key and `resume_enabled`.
  if (!comparison.tagPrompt) return replaceAtResumeSite(run, lastRead, TAG_UPGRADE_WHY, deadEvidence, rowAgent)
  const cwdStep = cwdStepFor(compared, comparison)
  if (cwdStep !== undefined) return cwdStep
  // no `resume` while the key is recorded, marked or not,
  // read after the sweep's await, so a key recorded during it is never resumed.
  const retired = retiredKeyReadingOf(key)
  if (retired.recorded) return retiredKeyAtResumeSite(run, lastRead, retired, rowAgent)
  // A key read recorded above whose entry was cleared during the sweep
  // still takes the `resume_enabled` false step.
  if (config.resume_enabled === false) return resumeDisabledAtResumeSite(run, lastRead, deadEvidence, rowAgent)
  // the Agent step, before every comparison that applies only to a matching
  // Agent: a different Row Agent (supported or not) is replaced with one
  // Fresh-Start Line; one that cannot be read is neither resumed nor
  // replaced (no read, timer or count; a later reading decides).
  switch (agentStepAt(ref, comparison.agentComparison)) {
    case 'replace':
      return replaceAtResumeSite(run, lastRead, AGENT_SWITCH_WHY, deadEvidence, rowAgent)
    case 'defer':
      return { key, action: 'deferred' }
    case 'match':
      break
  }
  if (!comparison.configDirMatches) {
    console.error(`[slack] spawnForPersona: ${configDirMismatchText(persona, ref, comparison)} — not resuming; replacing its row by a reuse spawn of the same id`)
    return replaceAtResumeSite(run, lastRead, CONFIG_DIR_MISMATCH_WHY, deadEvidence, rowAgent)
  }

  // a transcript whose last resumes in a row all ended before their
  // row reported in is not resumed again: one line, then the reuse spawn of
  // the same id brings the persona up fresh, through the replace step's
  // finished-row branch (a collision re-runs get-then-act once).
  // Nothing is deleted. A reuse that does not succeed leaves the run as it
  // is, so the next attempt makes the reuse again, not a resume.
  const endedInARow = resumesEndedUnreported.get(key) ?? 0
  if (endedInARow >= UNREPORTED_RESUME_FALLBACK_AFTER) {
    console.error(unreportedResumeFallbackLine(ref, endedInARow))
    return reuseFinishedRow(run, UNREPORTED_RESUME_REUSE_WHAT, () =>
      reuseSpawnForPersona(persona, config, { isStartup, lastRead, retiredAtStart: run.retiredAtStart, rowAgent }),
    )
  }

  // a resume replays the row's stored start arguments, so a conversation
  // started with another `model` or `effort` is not resumed. One Fresh-Start
  // Line, then the row is replaced as for a `config_dir` mismatch; the
  // replace step's own lines follow. A row with no session id holds no
  // conversation and skips this check only.
  if (rowHasSessionId(compared) && comparison.startValuesDiffering !== undefined && comparison.startValuesDiffering.length > 0) {
    console.error(freshStartLine(ref, comparison.startValuesDiffering))
    return replaceAtResumeSite(run, lastRead, START_VALUES_DIFFER_WHY, deadEvidence, rowAgent)
  }

  // the last check before the `resume`: for an Agent whose profile starts a
  // new conversation on a Bot MCP URL change, a missing or different label,
  // or none compared, is not resumed, whatever the session id. One
  // Fresh-Start Line, then the row is replaced as for differing Start Values.
  if (mcpUrlDiffers(comparison)) {
    console.error(mcpUrlFreshStartLine(ref))
    return replaceAtResumeSite(run, lastRead, MCP_URL_DIFFER_WHY, deadEvidence, rowAgent)
  }

  // resume_enabled: attempt resume
  console.error(`[slack] spawnForPersona: attempting resume for ${ref}`)
  return resumeAtSite<SpawnPersonaResult>({
    persona,
    isStartup,
    ref,
    lastRead,
    runningAgent: supportedRowAgentOf(compared.agent),
    config,
    head: LADDER_LOG_HEAD,
    marksDirectoryCounted: false,
    noTranscript: (err) => {
      console.error(
        `[slack] spawnForPersona: ${describeAgentDirectorFailure(err)} on resume for ${ref} — a reuse spawn of the same id follows; nothing is deleted`,
      )
      // the no-transcript step, through the replace
      // step's finished-row branch (the row `resume` refused is finished).
      // After ErrJsonlMissing the lost-transcript diagnosis runs first; a
      // refused diagnosis get ends the ladder with no launch (`failed`, which
      // the launch answers as `retrying`), and one that latched the persona
      // answers `latched`. ErrNoSessionId and
      // ErrJsonlNeverWritten lost no history, so they get no diagnosis and a
      // success answers `spawned`. The reuse spawn's outcomes are
      // a CONFLICT latches with the refused operation "reuse spawn"; a collision re-runs get-then-act once.
      return reuseFinishedRow(run, `${REUSE_SPAWN_WHAT} after its resume's no-transcript answer`, () =>
        noTranscriptReuse(persona, config, err, { isStartup, lastRead, retiredAtStart: run.retiredAtStart, rowAgent }),
      )
    },
    notResumable: (err) => spawnNotResumableAtLadder(run, err, deadEvidence),
    // `resume`'s ErrSpawnNotFound read the row gone,
    // which voids the path's dead evidence: the plain spawn after it, and any
    // get-then-act its collision runs, carry none.
    resumeNotFound: () => {
      const voided = voidDeadEvidence(run, deadEvidence, DEAD_EVIDENCE_VOIDED_BY_RESUME_NOT_FOUND)
      run = voided.run
      deadEvidence = voided.deadEvidence
    },
    // the plain spawn after `resume`'s
    // ErrSpawnNotFound collided: get-then-act, re-run once.
    plainSpawnCollided: () => plainSpawnCollisionAtLadder(run, RESUME_NOT_FOUND_SPAWN_WHAT),
  })
}

/**
 * `resumeOrFreshSpawn`'s retired-key rule, for persona
 * `run.persona` whose key the installed store has recorded (`retired`,
 * marked or not), after the find-missing run and the unresolvable-directory
 * deferral: never a `resume`. One line, then the reuse spawn of the same id
 * first, whatever row the path last read (`lastRead`), through the replace
 * step's finished-row branch (`reuseFinishedRow`): a finished row
 * or no row gets its new life (with no row an ordinary fresh spawn, HO rev
 * 15), `fresh-retired` with the mark set; a row still live makes
 * it collide, and get-then-act is re-run once, its collision `get` reading
 * the row and the ladder's retired-key rule deciding (`retiredKeyAtCollision`):
 * with no mark the old life goes through the live-row sequence with the
 * retired-key flag; with the mark set the live row is the new life and is
 * handled as any live row. A collision in that re-run arms the
 * collision cause and answers `retrying`, uncounted. Nothing is
 * deleted or killed here. Never throws.
 */
function retiredKeyAtResumeSite(run: LadderRun, lastRead: LatchRowState, retired: RetiredKeyReading, rowAgent: RowAgentKind): Promise<SpawnPersonaResult> {
  const { persona, config, isStartup, ref } = run
  console.error(
    `[slack] spawnForPersona: ${ref}'s key is retired (${describeRetiredMark(retired)}; last read ${describeLatchRowState(lastRead)}) — not resuming: a reuse spawn of the same id first; nothing is deleted`,
  )
  return reuseFinishedRow(run, RETIRED_KEY_REUSE_WHAT, () =>
    reuseSpawnForPersona(persona, config, { isStartup, lastRead, retiredAtStart: run.retiredAtStart, rowAgent }),
  )
}

/**
 * `resumeOrFreshSpawn`'s `resume_enabled` false step: one line, then no `resume`: the resume site's replacement
 * decides on the state last read and the path's evidence
 * (`replaceAtResumeSite`). Never throws.
 */
function resumeDisabledAtResumeSite(
  run: LadderRun,
  lastRead: LatchRowState,
  deadEvidence: CarriedDeadEvidence,
  rowAgent: RowAgentKind,
): Promise<SpawnPersonaResult> {
  console.error(`[slack] spawnForPersona: resume_enabled=false for ${run.ref} — not resuming; replacing its row by a reuse spawn of the same id`)
  return replaceAtResumeSite(run, lastRead, RESUME_DISABLED_WHY, deadEvidence, rowAgent)
}

/** The head of the collision ladder's lines. */
const LADDER_LOG_HEAD = '[slack] spawnForPersona:'

/** The replace step's reason for `resume_enabled` false. */
const RESUME_DISABLED_WHY = 'resume_enabled is false'

/** The replace step's reason for a `config_dir` label missing or different. */
const CONFIG_DIR_MISMATCH_WHY = 'its config_dir label is missing or differs'

/** The replace step's reason for a row whose Start Labels differ from the persona's `model` or `effort`. */
export const START_VALUES_DIFFER_WHY = 'its model or effort differs from what its conversation started with'

/** The replace step's reason for a row whose own `agent` names another Agent than the persona's, supported or not. */
export const AGENT_SWITCH_WHY = "its agent differs from the persona's configured agent"

/** The replace step's reason for a matching-Agent row whose Bot MCP URL label is missing or differs, for an Agent that compares it. */
export const MCP_URL_DIFFER_WHY = 'its Bot MCP URL label is missing or differs'

/**
 * A Resume Decision's Agent step on `comparison` (`compareRowAgent`'s answer
 * for the row the decision reads), for persona `ref`: a differing Row Agent
 * logs its one Fresh-Start Line (`agentSwitchFreshStartLine`, the old Agent
 * named only when supported) and answers `replace`; an unreadable one logs
 * `agentUnreadableDeferLine` once and answers `defer`, neither resuming nor
 * replacing the row; a matching one answers `match`, logging nothing. Never
 * echoes the row's value.
 */
function agentStepAt(ref: string, agentComparison: RowAgentComparison): 'match' | 'replace' | 'defer' {
  switch (agentComparison.kind) {
    case ROW_AGENT_MATCH:
      return 'match'
    case ROW_AGENT_DIFFERENT:
      console.error(agentSwitchFreshStartLine(ref, agentComparison.rowAgent, agentComparison.configuredAgent))
      return 'replace'
    case ROW_AGENT_UNREADABLE:
      console.error(agentUnreadableDeferLine(ref))
      return 'defer'
  }
}

/** Whether a row read by `get` holds a conversation: its `session_id` is a non-empty string. Pure. */
function rowHasSessionId(row: Pick<GetResult, 'session_id'>): boolean {
  return typeof row.session_id === 'string' && row.session_id !== ''
}

/** The replace step's reason for a row whose `cwd` differs from the persona's working directory by real path. */
const CWD_MISMATCH_WHY = "its cwd differs from the persona's working directory"

/** The words of a `config_dir` mismatch line: the label missing or changed, what it was and what it is now. */
function configDirMismatchText(persona: Persona, ref: string, configDir: RowPersonaComparison): string {
  const was = configDir.configDirLabel === undefined ? 'label absent' : `was=${configDir.configDirLabel}`
  return (
    `${ref} config_dir label ${configDir.configDirLabel === undefined ? 'missing' : 'changed'} ` +
    `(${was}, now=${configDir.expectedConfigDirLabel} for claude_config_dir=${persona.claude_config_dir ?? '<default>'})`
  )
}

export function configDirUnresolvedDuringLaunchLine(ref: string, settingKey: string): string {
  return `[slack] spawnForPersona: ${ref} ${settingKey} could not be resolved during the launch — keeping its row; not launching`
}

/**
 * the persona's claude_config_dir stopped resolving since this
 * ladder's pre-launch check, so a row's `config_dir` label has no verdict and
 * is no reason to replace it: the row is kept and nothing is launched; the
 * hold re-checks and launches once it resolves (`deferred`). Never throws.
 */
function deferForUnresolvedConfigDir(persona: Persona, ref: string): SpawnPersonaResult {
  const deferred = deferIfConfigDirUnresolvable(persona)
  if (deferred !== undefined) return deferred
  // It resolved again between the comparison and the re-check: nothing
  // holds it, and its next restart or health tick launches it.
  console.error(
    configDirUnresolvedDuringLaunchLine(ref, agentProfileFor(persona.agent).agentFolder.settingKey),
  )
  return { key: persona.key, action: 'deferred' }
}

// ---------------------------------------------------------------------------
// The one `resume` outcome handler
// ---------------------------------------------------------------------------

/** What a `resume` site gives the one `resume` outcome handler (`resumeAtSite`). */
interface ResumeSite<R> {
  readonly persona: Persona
  /** The exact deciding row; the no-read diagnostic seam supplies undefined. */
  readonly runningAgent: RunningAgent
  /** Whether the launch is part of the start pass (startup-errors entries are written only then). */
  readonly isStartup: boolean
  readonly ref: string
  /**
   * The row state the site last read before the `resume`: the state a
   * CONFLICT or UNUSABLE NAME latch records. `NOTHING_READ`
   * only at the forced `resume` (`_forceResumeForPersona`), which reads
   * nothing of the row first: a CONFLICT or UNUSABLE NAME there takes the one
   * latch-time `status` read, as the plain first spawn's does.
   */
  readonly lastRead: LastRowRead
  /** Captured configuration for a fresh spawn if resume finds no row. */
  readonly config: PersonaConfig
  /** The head of the site's lines (`[slack] spawnForPersona:`, or the live-row sequence's prefix). */
  readonly head: string
  /**
   * Whether a DIRECTORY failure (`ErrCwdNotFound`, `ErrCwdNotADirectory`) of
   * the `resume` or of the plain spawn after it is marked `countedClass`:
   * the live-row sequence's launch entry counts a failure only when it is
   * marked, while the restart path counts any
   * `failed` result that is not stopping.
   */
  readonly marksDirectoryCounted: boolean
  /** The no-transcript row (`ErrNoSessionId`, `ErrJsonlNeverWritten`, `ErrJsonlMissing`): the site's line and its reuse spawn of the same id. */
  readonly noTranscript: (err: AgentDirectorError) => Promise<R>
  /** The `ErrSpawnNotResumable` row: the site's not-resumable step. */
  readonly notResumable: (err: unknown) => Promise<R>
  /**
   * Told once when the `resume` answered `ErrSpawnNotFound`, before the plain
   * spawn after it (a read of the row as gone, which
   * voids the collision ladder path's dead evidence). Absent: nothing is told.
   */
  readonly resumeNotFound?: () => void
  /**
   * The collision row of the plain spawn after `ErrSpawnNotFound` (
   * `plainSpawnOutcomeAt`'s `collided`): the collision
   * ladder's get-then-act re-run once (`plainSpawnCollisionAtLadder`), or the
   * live-row sequence's end without its launch (`sequenceSpawnCollision`).
   */
  readonly plainSpawnCollided: (err: unknown) => Promise<R>
}


async function resumeAtSite<R>(site: ResumeSite<R>): Promise<SpawnPersonaResult | R> {
  const { persona, isStartup, ref, lastRead, head } = site
  const { key } = persona
  try {
    const launched: ResumeResult = await launchPrepared(persona, ref, 'resume', (client) =>
      client.resume({ instance_id: personaInstanceId(key) }),
      site.runningAgent,
    )
    console.error(`${head} resumed ${ref}`)
    // a latch re-check's retry that was not refused clears the
    clearLatchBeforeOutcome(key)
    // A resumed bot faces the same startup dialogs as a fresh one. Its row
    // reads `pending` from the resume until its session reports in (HO C5),
    // spawn.
    afterLaunchSucceeded(key, ref, LAUNCH_VERB_RESUME, launched)
    return { key, action: 'resumed' }
  } catch (err) {
    const promptFailure = promptFailureResult(key, err)
    if (promptFailure) return promptFailure
    // a latch re-check's retry whose answer is definite clears
    // the latch before the answer's own row (the no-transcript reuse, the
    // spawn after ErrSpawnNotFound, a counted failure) is handled.
    if (isDefiniteLaunchAnswer(err, 'resume')) clearLatchBeforeOutcome(key)
    if (isNoTranscriptResumeError(err)) return site.noTranscript(err)
    if (isAdErrorInstance(err, ErrSpawnNotResumable)) return site.notResumable(err)
    if (isAdErrorInstance(err, ErrSpawnNotFound)) {
      site.resumeNotFound?.()
      return plainSpawnAfterResumeNotFound(site)
    }
    const notResumed = await resumeFailedAt(persona, err, isStartup, ref, lastRead)
    return site.marksDirectoryCounted ? withDirectoryCounted(notResumed, err) : notResumed
  }
}

// ---------------------------------------------------------------------------
// A resumed launch counts once its row reports in
// ---------------------------------------------------------------------------

/**
 * How many resumes of a persona's transcript in a row may end before their
 * row reports in before the collision ladder stops resuming it and brings the
 * persona up fresh. agent-director's `resume` only checks that the
 * transcript file exists, and Claude Code exits before SessionStart on one
 * that holds no conversation it can load (empty, not JSON, metadata only), so
 * every resume of it returns success and then ends. The persona's row holds
 * one transcript from one fresh launch to the next, so the resumes counted
 * here, with no fresh launch and no report-in between them, are of one
 * transcript.
 */
export const UNREPORTED_RESUME_FALLBACK_AFTER = 2

/**
 * A resumed launch of a persona whose result waits on its row.
 * `counted`: a counting site handed the result to the record
 * (`countResumeWhenSettled`), so it is counted once a read settles it.
 * `reportedIn`: how a read settled it (true: its row reported in; false: it
 * ended before reporting in); absent while unsettled. `ownKills`: CSCB's own
 * kills of its row running now (`withResumeHeldForOwnKill`); while above 0,
 * no read settles it as ended.
 */
interface UnreportedResume {
  counted: boolean
  reportedIn?: boolean
  ownKills: number
}

/**
 * Each persona's resumed launch whose result waits on its row: set by
 * the after-launch step of a `resume` (`noteLaunchForResumeCount`), settled by
 * the first shared own-row read that reads the row live out of `pending` or
 * finished (`settleResumeOnRead`), and counted once it is both settled and
 * handed over (`countSettledResume`). Forgotten at the count, at the next
 * launch call that returned success, when CSCB's own kill of its row ended it
 * unsettled (`withResumeHeldForOwnKill`), at the persona's teardown
 * (`forgetLaunchCalls`) and by `_resetInFlightLaunches`.
 */
const unreportedResumes = new Map<string, UnreportedResume>()

/**
 * Per persona key, how many of its resumes in a row ended before their row
 * reported in, which the collision ladder compares with
 * `UNREPORTED_RESUME_FALLBACK_AFTER` before a `resume`. Forgotten when a read
 * finds the row live out of `pending`, at a plain or reuse spawn's success (a
 * fresh life, on a new transcript), at the persona's teardown
 * (`forgetLaunchCalls`) and by `_resetInFlightLaunches`.
 */
const resumesEndedUnreported = new Map<string, number>()

/**
 * The state `settleResumeOnRead` names for a read that found no row
 * (`ErrSpawnNotFound`), in `resumeEndedUnreportedLine`'s `state=`: one grep
 * token, as the latch's (`describeLatchRowState`) and the old-life hold's
 * (`OLD_LIFE_ROW_READ_NO_ROW`) are.
 */
export const RESUME_READ_NO_ROW = 'no-row'

/**
 * The after-launch step's note of persona `key`'s launch call that returned
 * success, by `verb`: a `resume` starts the record of its result,
 * which waits on its row; a plain or reuse spawn starts a fresh life, on a new
 * transcript, so the persona's record and its run of resumes that ended
 * before reporting in are forgotten. Silent; never throws.
 */
function noteLaunchForResumeCount(key: string, verb: LaunchVerb): void {
  if (verb === LAUNCH_VERB_RESUME) {
    unreportedResumes.set(key, { counted: false, ownKills: 0 })
    return
  }
  unreportedResumes.delete(key)
  resumesEndedUnreported.delete(key)
}


async function withResumeHeldForOwnKill<R extends { readonly outcome: unknown }>(key: string, kill: () => Promise<R>): Promise<R> {
  const held = unreportedResumes.get(key)
  if (held === undefined || held.reportedIn !== undefined) return kill()
  held.ownKills++
  let ended = false
  try {
    const result = await kill()
    ended = killLetsNextStepRun(result.outcome)
    return result
  } finally {
    held.ownKills--
    if (ended && held.reportedIn === undefined && unreportedResumes.get(key) === held) unreportedResumes.delete(key)
  }
}

/**
 * Hand persona `key`'s resumed launch's result to its record, in place of
 * counting it now: the restart path's `launchSession` and
 * `countLaunchOutsideRestartWork` call it for a `resumed` result. A record a
 * read settled already is counted at once; an unsettled one is counted when a
 * read settles it. With no record, or one already handed over, nothing.
 * Never throws.
 */
function countResumeWhenSettled(key: string): void {
  const record = unreportedResumes.get(key)
  if (record === undefined || record.counted) return
  record.counted = true
  if (record.reportedIn !== undefined) countSettledResume(key, record.reportedIn)
}

/**
 * The counted line of persona `key`'s resumed launch whose row ended before
 * reporting in, logged by the failure count
 * (`recordLaunchResultOutsideRestartWork`). Pure.
 *
 * [slack] Resumed launch failed for persona=<key>: its row ended before reporting in — counted
 */
export function resumedLaunchFailedLine(key: string): string {
  return `[slack] Resumed launch failed for persona=${key}: its row ended before reporting in — counted`
}

/**
 * The line when counting persona `ref`'s settled resumed launch threw
 * `failure` is the thrown value as `describeThrownValue` renders it
 * (redacted). A count throws when its cap notice (`onCapReached`) does, and
 * `countLaunchFailure` calls that only after it has recorded the failure,
 * logged the counted line (`resumedLaunchFailedLine`) and set the cap latch:
 * the failure stays counted, and no later cap notice is sent in that
 * episode. Pure.
 *
 * [slack] counting the resumed launch of <ref> failed: <failure>
 */
export function resumeCountFailedLine(ref: string, failure: string): string {
  return `[slack] counting the resumed launch of ${ref} failed: ${failure}`
}

/**
 * Count persona `key`'s resumed launch once, settled and handed over:
 * its record is forgotten, then a report-in is a success and an end before it
 * a counted launch failure (`recordLaunchResultOutsideRestartWork`, the cap
 * notice at the cap), with its line (`resumedLaunchFailedLine`); a count that
 * throws (a throwing cap notice, after the failure is recorded and the cap
 * latch set) logs `resumeCountFailedLine`. Never throws.
 */
function countSettledResume(key: string, reportedIn: boolean): void {
  if (!personaEligibleNow(key)) return
  unreportedResumes.delete(key)
  try {
    recordLaunchResultOutsideRestartWork(key, reportedIn, resumedLaunchFailedLine(key))
  } catch (err) {
    console.error(resumeCountFailedLine(keyRef(key), describeThrownValue(err)))
  }
}

/**
 * The line of a read `at` that found persona `ref`'s resumed launch ended
 * before its row reported in, with the state it read (`ended`,
 * `missing` or `no-row`, `RESUME_READ_NO_ROW`) and how many resumes in a row
 * have now ended so:
 *
 * [slack] <site>: <what> for <ref>: its resumed launch ended before reporting in (state=<state>) — <n> resume(s) in a row ended so; at <N> the ladder makes a reuse spawn in place of a resume
 */
export function resumeEndedUnreportedLine(at: OwnRowReadSite, ref: string, state: string, endedInARow: number): string {
  return (
    `[slack] ${at.site}: ${at.what} for ${ref}: its resumed launch ended before reporting in (state=${state}) — ` +
    `${endedInARow} resume(s) in a row ended so; at ${UNREPORTED_RESUME_FALLBACK_AFTER} the ladder makes a reuse spawn in place of a resume`
  )
}


function settleResumeOnRead(key: string, answer: { readonly state: unknown } | { readonly thrown: unknown }, at: OwnRowReadSite): void {
  try {
    let state: string
    if ('thrown' in answer) {
      if (!isAdErrorInstance(answer.thrown, ErrSpawnNotFound)) return
      state = RESUME_READ_NO_ROW
    } else {
      if (typeof answer.state !== 'string') return
      state = answer.state
    }
    const reportedIn = state !== AGENT_DIRECTOR_PENDING_STATE && AGENT_DIRECTOR_LIVE_STATES.has(state)
    if (!reportedIn && state !== RESUME_READ_NO_ROW && !AGENT_DIRECTOR_DEAD_STATES.has(state)) return
    if (reportedIn) resumesEndedUnreported.delete(key)
    const record = unreportedResumes.get(key)
    if (record === undefined || record.reportedIn !== undefined) return
    // CSCB's own kill of the row runs: a finished row is that kill's end, no
    // failed resume (`withResumeHeldForOwnKill`).
    if (!reportedIn && record.ownKills > 0) return
    record.reportedIn = reportedIn
    if (!reportedIn) {
      const endedInARow = (resumesEndedUnreported.get(key) ?? 0) + 1
      resumesEndedUnreported.set(key, endedInARow)
      console.error(resumeEndedUnreportedLine(at, at.ref ?? keyRef(key), state, endedInARow))
    }
    if (record.counted) countSettledResume(key, reportedIn)
  } catch {
    /* the rule never changes what the read answers */
  }
}

/** What the lines of the reuse spawn the collision ladder makes in place of a resume call it. */
const UNREPORTED_RESUME_REUSE_WHAT = 'reuse spawn in place of a resume'

/**
 * The collision ladder's one line when it brings persona `ref` up fresh in
 * place of a `resume`: its last `endedInARow` resumes in a row
 * (`UNREPORTED_RESUME_FALLBACK_AFTER` or more) ended before their row
 * reported in.
 *
 * [slack] spawnForPersona: <ref>: its last <n> resumes in a row ended before reporting in — not resuming its transcript again: a reuse spawn of the same id brings it up fresh, without its conversation; nothing is deleted
 */
export function unreportedResumeFallbackLine(ref: string, endedInARow: number): string {
  return (
    `${LADDER_LOG_HEAD} ${ref}: its last ${endedInARow} resumes in a row ended before reporting in — ` +
    'not resuming its transcript again: a reuse spawn of the same id brings it up fresh, without its conversation; nothing is deleted'
  )
}

/**
 * The line before the plain spawn that follows `resume`'s `ErrSpawnNotFound`
 * at either `resume` site (`head`):
 * `<head> ErrSpawnNotFound on resume for <ref> — fresh-spawn: one plain spawn of the same id, which makes agent-director's pre-spawn scan; no spawn-failure notice for the ErrSpawnNotFound`
 */
export function resumeNotFoundSpawnLine(head: string, ref: string): string {
  return `${head} ErrSpawnNotFound on resume for ${ref} — fresh-spawn: one plain spawn of the same id, which makes agent-director's pre-spawn scan; no spawn-failure notice for the ErrSpawnNotFound`
}

/** What the lines of the plain spawn after `resume`'s `ErrSpawnNotFound` call it. */
const RESUME_NOT_FOUND_SPAWN_WHAT = 'fresh spawn after ErrSpawnNotFound on resume'

/**
 * `resume`'s `ErrSpawnNotFound` row: the row is
 * gone (an operator's action, or `expire` removed it before `resume`'s
 * move), so one plain spawn of `cscb_<key>` from `site.config`
 * (`buildSpawnParams`, no reuse flag) through the one plain-spawn
 * outcome handler (`plainSpawnOutcomeAt`); agent-director's pre-spawn scan
 * runs inside it (HO rev 15). No spawn-failure notice is posted for the
 * `ErrSpawnNotFound` itself. A success runs the after-launch step and
 * answers `spawned`; a collision takes the site's collision row
 * (`site.plainSpawnCollided`: get-then-act at the collision ladder, the
 * sequence's end without its launch at the live-row sequence's entry); a
 * failure takes the plain spawn's handling (`plainSpawnFailedAt`): its
 * CONFLICT (the scan's refusal, or one after "duplicate session") latches
 * with the refused operation "plain spawn" and `site.lastRead`, since
 * `resume` is not a read; its `ErrTmuxSessionCreate` is one counted launch
 * failure. A DIRECTORY failure is marked `countedClass` where the site asks
 * (`site.marksDirectoryCounted`). Never throws.
 */
async function plainSpawnAfterResumeNotFound<R>(site: ResumeSite<R>): Promise<SpawnPersonaResult | R> {
  const { persona, isStartup, ref, lastRead, head, config } = site
  console.error(resumeNotFoundSpawnLine(head, ref))
  return plainSpawnOutcomeAt<R>({
    persona,
    isStartup,
    ref,
    config,
    what: RESUME_NOT_FOUND_SPAWN_WHAT,
    lastRead,
    marksDirectoryCounted: site.marksDirectoryCounted,
    spawnedLine: () => `${head} fresh-spawned (after ErrSpawnNotFound on resume) for ${ref}`,
    collided: site.plainSpawnCollided,
  })
}

/** `result` marked `countedClass` when it is `failed`, not stopping, and `err`'s class is DIRECTORY; otherwise `result` as it is. */
function withDirectoryCounted(result: SpawnPersonaResult, err: unknown): SpawnPersonaResult {
  if (!isUnstoppedFailure(result) || classifyAdError(err).errorClass !== AD_ERROR_CLASS_DIRECTORY) return result
  return { ...result, countedClass: true }
}

// ---------------------------------------------------------------------------
// The re-read of a persona's row before a decision
// ---------------------------------------------------------------------------

/** The re-read latched the persona (a latching note, a `pending` row with no launch start, an UNUSABLE NAME answer), or found it latched. */
export const ROW_REREAD_LATCHED = 'latched'
/** The re-read failed (any error but `ErrSpawnNotFound` and an UNUSABLE NAME answer): the shared read's error rows applied. */
export const ROW_REREAD_REFUSED = 'refused'
export const ROW_REREAD_SKIPPED = 'skipped'
/** The row reads `ended` or `missing`, or there is none (`ErrSpawnNotFound`). */
export const ROW_REREAD_FINISHED = 'finished'
/** The row reads `pending`. */
export const ROW_REREAD_PENDING = 'pending'
/** The row reads a known live state other than `pending` (`AGENT_DIRECTOR_LIVE_STATES`). */
export const ROW_REREAD_LIVE = 'live'
/** The row reads a state CSCB does not know (neither finished nor in `AGENT_DIRECTOR_LIVE_STATES`), or one that could not be read. Never leads to a kill. */
export const ROW_REREAD_UNKNOWN = 'unknown'

/** What one re-read of a persona's own row found (`rereadPersonaRow`). */
export type PersonaRowReread =
  | { readonly kind: typeof ROW_REREAD_LATCHED }
  | { readonly kind: typeof ROW_REREAD_REFUSED }
  | { readonly kind: typeof ROW_REREAD_SKIPPED }
  | { readonly kind: typeof ROW_REREAD_FINISHED; readonly lastRead: LatchRowState }
  | { readonly kind: typeof ROW_REREAD_PENDING; readonly row: GetResult; readonly lastRead: LatchRowState }
  | { readonly kind: typeof ROW_REREAD_LIVE; readonly row: GetResult; readonly lastRead: LatchRowState }
  | { readonly kind: typeof ROW_REREAD_UNKNOWN; readonly row: GetResult; readonly lastRead: LatchRowState }

/** The re-read of one kind. */
type PersonaRowRereadOf<K extends PersonaRowReread['kind']> = Extract<PersonaRowReread, { readonly kind: K }>

/** A re-read, in words, for a line: `the read latched the persona`, `the read failed`, `state=<state>` or `state=no-row`. */
export function describePersonaRowReread(reread: PersonaRowReread): string {
  switch (reread.kind) {
    case ROW_REREAD_SKIPPED:
      return 'the read was skipped'
    case ROW_REREAD_LATCHED:
      return 'the read latched the persona'
    case ROW_REREAD_REFUSED:
      return 'the read failed'
    default:
      return `state=${describeLatchRowState(reread.lastRead)}`
  }
}

/**
 * One `get` of persona `key`'s own row through the shared own-row read
 * (`readPersonaOwnRow`; `what` at `site` names it in the
 * lines), its latch and error rows applying: a read that latched the
 * persona (a `provenance_conflict` note, its own `pending` row with no launch
 * start, an UNUSABLE NAME answer), or a persona latched elsewhere while it
 * was awaited (`latchedAfterOwnRowRead`), answers `latched`; a read error is
 * a refusal (`refusalAt`: one line; the `get` ran inside the caller's
 * attempt, so an error the arming predicate answers a cause for armed the
 * retry timer with its read-error cause) and answers `refused`;
 * `ErrSpawnNotFound` answers `finished` with no row; a row answers
 * `finished` (`ended`, `missing`), `pending`, `live` (another state in
 * `AGENT_DIRECTOR_LIVE_STATES`) or `unknown` (any other state, an unreadable
 * one included) by its state, with the state read as the state last read.
 * Never throws.
 */
async function rereadPersonaRow(
  key: string,
  ref: string,
  site: string,
  what: string,
  onFinishedRow?: (row: GetResult) => void,
): Promise<PersonaRowReread> {
  const read = await readPersonaOwnRow(key, { site, what, ref })
  if (read.kind === OWN_ROW_READ_SKIPPED) return { kind: ROW_REREAD_SKIPPED }
  if (read.kind === OWN_ROW_READ_LATCHED || (read.kind === OWN_ROW_READ_ROW && read.latched)) return { kind: ROW_REREAD_LATCHED }
  // the get is awaited, and the persona may have latched elsewhere meanwhile.
  if (latchedAfterOwnRowRead(key, site, what, ref)) return { kind: ROW_REREAD_LATCHED }
  if (read.kind === OWN_ROW_READ_ABSENT) return { kind: ROW_REREAD_FINISHED, lastRead: LATCH_ROW_STATE_NO_ROW }
  if (read.kind === OWN_ROW_READ_REFUSED) {
    if (refusalAt(key, read.error, 'get', site, what, ref) === undefined) {
      // Not reached: every `get` error but ErrSpawnNotFound and UNUSABLE NAME is a refusal.
      console.error(`[slack] ${site}: ${what} failed for ${ref}: ${describeAdFailureForLog(read.error)} — nothing more is called`)
    }
    return { kind: ROW_REREAD_REFUSED }
  }
  const { row } = read
  const lastRead = latchRowStateRead(row.state)
  if (AGENT_DIRECTOR_DEAD_STATES.has(row.state)) {
    // the finished row itself, for a caller that reports on it; the answer's shape is unchanged.
    try { onFinishedRow?.(row) } catch { /* a sink's failure changes nothing about the re-read */ }
    return { kind: ROW_REREAD_FINISHED, lastRead }
  }
  if (row.state === AGENT_DIRECTOR_PENDING_STATE) return { kind: ROW_REREAD_PENDING, row, lastRead }
  if (AGENT_DIRECTOR_LIVE_STATES.has(row.state)) return { kind: ROW_REREAD_LIVE, row, lastRead }
  return { kind: ROW_REREAD_UNKNOWN, row, lastRead }
}

// ---------------------------------------------------------------------------
// The not-resumable step
// ---------------------------------------------------------------------------

/** What the not-resumable step's `get` is called in its lines. */
export const NOT_RESUMABLE_REREAD_WHAT = 'get after ErrSpawnNotResumable'

/** The re-read latched the persona: nothing more is called for it. */
export const NOT_RESUMABLE_LATCHED = 'latched'
/** The row reads `pending`: a launch in progress, not a failure. */
export const NOT_RESUMABLE_PENDING = 'pending'
/** The row reads another known live state and the path holds dead evidence: the live-row sequence, ending in `resume`. */
export const NOT_RESUMABLE_SEQUENCE = 'live-row-sequence'
/** A lost race: the row live with no dead evidence (or the sequence barred), a state CSCB does not know, `ended`, `missing`, no row, or the read refused. */
export const NOT_RESUMABLE_LOST_RACE = 'lost-race'

/** What the not-resumable step decided (`decideNotResumable`), with the re-read it decided on. */
export type NotResumableDecision =
  | { readonly answer: typeof NOT_RESUMABLE_LATCHED; readonly reread: PersonaRowReread }
  | { readonly answer: typeof NOT_RESUMABLE_PENDING; readonly reread: PersonaRowRereadOf<typeof ROW_REREAD_PENDING> }
  | { readonly answer: typeof NOT_RESUMABLE_SEQUENCE; readonly reread: PersonaRowRereadOf<typeof ROW_REREAD_LIVE> }
  | { readonly answer: typeof NOT_RESUMABLE_LOST_RACE; readonly reread: PersonaRowReread }

/**
 * The not-resumable step's decision on its re-read:
 *   - the read latched the persona → `latched`;
 *   - `pending` → `pending`, whatever evidence the path holds: a launch in
 *     progress, which starts no live-row sequence of its own;
 *   - another known live state (`live`) → `live-row-sequence` only when
 *     `deadEvidence` is dead evidence (`isDeadEvidence`, decided again from
 *     its source) and the sequence is not barred (`sequenceBarred`: the
 *     `resume` is the live-row sequence's own step 6, which never starts a
 *     second one); otherwise `lost-race`;
 *   - a state CSCB does not know (`unknown`), whatever evidence the path
 *     holds → `lost-race`: an unknown state never leads to a kill;
 *   - `ended`, `missing`, no row, or a refused read → `lost-race`.
 * Pure; never throws.
 */
export function decideNotResumable(
  reread: PersonaRowReread,
  deadEvidence: CarriedDeadEvidence,
  sequenceBarred: boolean,
): NotResumableDecision {
  switch (reread.kind) {
    case ROW_REREAD_LATCHED:
      return { answer: NOT_RESUMABLE_LATCHED, reread }
    case ROW_REREAD_PENDING:
      return { answer: NOT_RESUMABLE_PENDING, reread }
    case ROW_REREAD_LIVE:
      return !sequenceBarred && isDeadEvidence(deadEvidence.source)
        ? { answer: NOT_RESUMABLE_SEQUENCE, reread }
        : { answer: NOT_RESUMABLE_LOST_RACE, reread }
    default:
      return { answer: NOT_RESUMABLE_LOST_RACE, reread }
  }
}

/** What the not-resumable step is told by its site. */
export interface NotResumableStepOptions {
  /** The log prefix's site, which names the `get` in the shared read's lines. */
  readonly site: string
  /** The dead evidence the path that reached the `resume` holds; none when absent. */
  readonly deadEvidence?: CarriedDeadEvidence
  /** True at the live-row sequence's own step-6 `resume`: no answer starts a sequence. */
  readonly sequenceBarred: boolean
}

/**
 * The not-resumable step: what follows a `resume` of persona
 * `key`'s `cscb_<key>` that answered `ErrSpawnNotResumable`, which is never
 * by itself a reason to kill and replace. One `get` of the row through the
 * shared own-row read (`rereadPersonaRow`, so a `provenance_conflict` note
 * latches; a refused read takes the shared read's error rows), and
 * the decision on it (`decideNotResumable`). The step itself calls nothing
 * more: each site acts on the decision (`spawnNotResumableAtLadder` at the
 * collision ladder, `sequenceNotResumable` at the live-row sequence's
 * launch entry) and logs its one line (`spawnNotResumableLine`). Never
 * throws.
 */
export async function notResumableStep(key: string, ref: string, options: NotResumableStepOptions): Promise<NotResumableDecision> {
  const reread = await rereadPersonaRow(key, ref, options.site, NOT_RESUMABLE_REREAD_WHAT)
  return decideNotResumable(reread, options.deadEvidence ?? CARRIED_DEAD_EVIDENCE_NONE, options.sequenceBarred)
}

/**
 * The not-resumable step's one line at a site (`head`), naming the failure
 * (`failure`, a redacting describer's output), the re-read, the dead
 * evidence the path held (`evidence`; absent at the live-row sequence's own
 * `resume`, which carries none) and what follows (`outcome`):
 * `<head> <failure> on resume for <ref> — re-read: <re-read>[; <describeDeadEvidence>] — <outcome> (|)`
 */
export function spawnNotResumableLine(
  head: string,
  ref: string,
  failure: string,
  reread: PersonaRowReread,
  evidence: CarriedDeadEvidence | undefined,
  outcome: string,
): string {
  const held = evidence === undefined ? '' : `; ${describeDeadEvidence(evidence)}`
  return `${head} ${failure} on resume for ${ref} — re-read: ${describePersonaRowReread(reread)}${held} — ${outcome}`
}

/** The outcome a re-read that latched the persona gives at the collision ladder. */
export const REREAD_LATCHED_OUTCOME = 'the persona is latched: answering latched; nothing more is called for it'

/** The outcome of the not-resumable step's `pending` answer at the collision ladder. */
export const NOT_RESUMABLE_PENDING_OUTCOME =
  "a launch in progress, not a failure: nothing counted or posted, and no live-row sequence of its own; the ladder's pending step decides"

/**
 * The outcome of the not-resumable step's sequence answer at the collision
 * ladder, with the start entry's answer: `held` for a persona held on
 * `ErrInvalidFlags`, `sequence-waiting` for any other.
 */
export function notResumableSequenceOutcome(startAnswer: string): string {
  return `the path holds dead evidence and the row is live: the live-row sequence, with the conversation kept (alert context ${KILL_FAILURE_CONTEXT_RECOVERY}), ending in resume; start answered ${startAnswer} — answering ${sequenceStartAction(startAnswer)}; no other call, nothing counted`
}

/** The outcome of a lost race at the collision ladder, with whether the retry timer was armed. */
export function lostRaceOutcome(armed: boolean): string {
  return `a lost race: nothing killed, deleted or launched; answering retrying, no spawn-failure notice, nothing counted; the retry timer ${armed ? 'is armed' : 'could not be armed'} (cause=${UNAVAILABLE_RETRY_CAUSE_LOST_RACE})`
}

/**
 * The not-resumable step at the collision ladder (`resumeOrFreshSpawn`'s
 * `ErrSpawnNotResumable` row), for the path
 * holding `deadEvidence`. One re-read and its decision (`notResumableStep`),
 * one line naming the re-read, the evidence and what follows
 * (`spawnNotResumableLine`), then:
 *   - `latched`: `latched`, nothing more called;
 *   - `pending`: the ladder's `pending` step (`ladderPendingRowStep`), whose
 *     answer is the result: a covered row's `no-op`, with no kill or launch,
 * or, for a row that is not covered live-row sequence through
 *     the replace step. Nothing is counted or posted here, and nothing is
 *     armed beyond what that step arms;
 *   - `live-row-sequence`: one start of the live-row sequence through the
 *     start entry (`startLiveRowSequence`), seeded with the re-read state,
 *     entry at step 1, the conversation kept, the retired-key flag unset (the
 * start entry sets it if the key is recorded by then), ending in
 *     a launch, alert context `recovery`; its step 6 is a `resume` when the
 * row has a session id and the persona may resume it. The
 *     answer is `sequence-waiting` whatever the start entry answers but
 * `held`, which answers `held`, with no other call and
 * nothing counted;
 *   - `lost-race`: nothing killed, deleted or launched; the persona's retry
 *     timer armed with the lost-race cause through the outage state's site
 *     entry (`reportLostRaceAtSite`; the attempt records it), and
 * `retrying`: no notice, no `spawn-failed` entry,
 *     nothing counted. The persona is re-evaluated at
 *     its next tick or retry.
 * Never throws.
 */
async function spawnNotResumableAtLadder(run: LadderRun, err: unknown, deadEvidence: CarriedDeadEvidence): Promise<SpawnPersonaResult> {
  const { persona, ref } = run
  const { key } = persona
  const decision = await notResumableStep(key, ref, { site: 'spawnForPersona', deadEvidence, sequenceBarred: false })
  if (decision.reread.kind === ROW_REREAD_SKIPPED || !personaEligibleNow(key)) return { key, action: 'deferred' }
  const log = (outcome: string): void => {
    console.error(spawnNotResumableLine(LADDER_LOG_HEAD, ref, describeAgentDirectorFailure(err), decision.reread, deadEvidence, outcome))
  }
  switch (decision.answer) {
    case NOT_RESUMABLE_LATCHED:
      log(REREAD_LATCHED_OUTCOME)
      return { key, action: 'latched' }
    case NOT_RESUMABLE_PENDING:
      log(NOT_RESUMABLE_PENDING_OUTCOME)
      return ladderPendingRowStep(run, decision.reread.row, decision.reread.lastRead)
    case NOT_RESUMABLE_SEQUENCE: {
      // A `resume` was made, so the key was not recorded at the path's
      // decision; the start entry sets the flag if it is recorded now.
      const { startAnswer, result } = startRecoverySequence(run, decision.reread.lastRead, true, false)
      log(notResumableSequenceOutcome(startAnswer))
      return result
    }
    case NOT_RESUMABLE_LOST_RACE:
      return lostRaceAtLadder(key, log)
  }
}

/** The lost race at a collision ladder site: the lost-race cause armed, `log`'s one line, `retrying`. */
function lostRaceAtLadder(key: string, log: (outcome: string) => void): SpawnPersonaResult {
  const armed = reportLostRaceAtSite(key)
  log(lostRaceOutcome(armed))
  return { key, action: SPAWN_ACTION_RETRYING }
}

// ---------------------------------------------------------------------------
// The pending-row step
// ---------------------------------------------------------------------------

/** The head of the pending-row step's own lines. */
export const PENDING_ROW_STEP_LOG_PREFIX = '[slack] pending-row:'

/** Who reads, in the own-row lines of the read-and-step entry's `get` (`readAndStepPendingRow`; the persona's ref is added). */
export const PENDING_ROW_STEP_GET_SITE: OwnRowReadSite = Object.freeze({ site: 'pendingRowStep', what: 'pending-row get' })

/** The read-and-step entry's answer when its read latched the persona, or found it latched. */
export const PENDING_ROW_STEP_LATCHED = 'latched'
/** The read-and-step entry's answer when its `get` read the row in a state other than `pending`. */
export const PENDING_ROW_STEP_NOT_PENDING = 'not-pending'
/** The read-and-step entry's answer when its `get` answered `ErrSpawnNotFound`: the row is gone. */
export const PENDING_ROW_STEP_NO_ROW = 'no-row'
/** The read-and-step entry's answer when the shared read refused its `get` (its own error rows applied, its cause armed inside an attempt). */
export const PENDING_ROW_STEP_REFUSED = 'refused'
export const PENDING_ROW_STEP_SKIPPED = 'skipped'

/**
 * What the read-and-step entry answers (`readAndStepPendingRow`
 *): the covered row's arm, the undecided row's arm, the
 * uncovered row's sequence start (the start entry's answer), a latch, the
 * state another live or finished row read, no row, or a refused read.
 * `armed` is whether the persona's timer was asked to arm (false for a
 * latched persona, or with no trigger sink installed).
 */
export type PendingRowStepAnswer =
  | {
      readonly kind: typeof PENDING_ROW_COVERED
      readonly armed: boolean
      /** The row the `get` read (`pending`, with its raw launch start): the row read the pending-row rule runs on. */
      readonly row: PendingRowRuleRow
    }
  | { readonly kind: typeof PENDING_ROW_UNDECIDED; readonly reason: PendingRowUndecidedReason; readonly armed: boolean }
  | {
      readonly kind: typeof PENDING_ROW_NOT_COVERED
      readonly reason: PendingRowNotCoveredReason
      readonly startAnswer: LiveRowSequenceStartEntryAnswer
    }
  | { readonly kind: typeof PENDING_ROW_STEP_LATCHED }
  | { readonly kind: typeof PENDING_ROW_STEP_NOT_PENDING; readonly state: string }
  | { readonly kind: typeof PENDING_ROW_STEP_NO_ROW }
  | { readonly kind: typeof PENDING_ROW_STEP_REFUSED; readonly error: unknown }
  | { readonly kind: typeof PENDING_ROW_STEP_SKIPPED }

/**
 * The replace step's reason, and the uncovered-row line's words, for a
 * reason a `pending` row is not covered. A function, so the module's later
 * constants are read at call time. Pure.
 */
function pendingRowNotCoveredWhy(reason: PendingRowNotCoveredReason): string {
  switch (reason) {
    case PENDING_ROW_REASON_RETIRED_OLD_LIFE:
      return `${RETIRED_KEY_WHY} and no new life has begun yet, so the row is the old life`
    case PENDING_ROW_REASON_CWD_MISMATCH:
      return CWD_MISMATCH_WHY
    case PENDING_ROW_REASON_TAG_PROMPT_MISSING:
      return TAG_UPGRADE_WHY
    case PENDING_ROW_REASON_CONFIG_DIR_MISMATCH:
      return CONFIG_DIR_MISMATCH_WHY
  }
}

/** The undecided-row line's words for each reason a `pending` row's cover is undecided. */
function pendingRowUndecidedWhy(reason: PendingRowUndecidedReason, settingKey: string): string {
  const reasons: Readonly<Record<PendingRowUndecidedReason, string>> = {
    [PENDING_ROW_REASON_CWD_UNRESOLVED]: 'its working_directory does not resolve to a real path now',
    [PENDING_ROW_REASON_CONFIG_DIR_UNRESOLVED]: `its ${settingKey} cannot be resolved now`,
  }
  return reasons[reason]
}


export function uncoveredPendingRowLine(ref: string, reason: PendingRowNotCoveredReason): string {
  return `${PENDING_ROW_STEP_LOG_PREFIX} ${ref}'s pending row is not covered (${reason}: ${pendingRowNotCoveredWhy(reason)}) — it goes through the live-row sequence, the conversation not kept (alert context ${KILL_FAILURE_CONTEXT_RECOVERY}); no approver, nothing typed`
}


export function undecidedPendingRowLine(ref: string, reason: PendingRowUndecidedReason, armed: boolean, settingKey: string): string {
  const timer = armed ? 'its retry timer is armed in pending-only mode' : 'its retry timer could not be armed'
  return `${PENDING_ROW_STEP_LOG_PREFIX} ${ref}'s pending row is undecided (${reason}: ${pendingRowUndecidedWhy(reason, settingKey)}) — no approver, no sequence; ${timer}, and the next read decides again`
}

/**
 * The line for a configured persona's own `pending` row with no launch
 * start that reached the pending-row step: the read
 * that found it latched the persona, so nothing is armed or started:
 *
 * [slack] pending-row: <ref>'s pending row has no launch start — nothing armed, no sequence
 */
export function noLaunchStartPendingRowLine(ref: string): string {
  return `${PENDING_ROW_STEP_LOG_PREFIX} ${ref}'s pending row has no launch start — nothing armed, no sequence`
}

/**
 * The line for a covered or undecided `pending` row whose persona is latched,
 * so its retry timer is not armed, naming the
 * persona reference `ref`:
 *
 * [slack] pending-row: not arming <ref>'s retry timer for its pending row — the persona is latched
 *
 * Pure.
 */
export function latchedNoArmPendingRowLine(ref: string): string {
  return `${PENDING_ROW_STEP_LOG_PREFIX} not arming ${ref}'s retry timer for its pending row — the persona is latched`
}

/**
 * Arm persona `key`'s retry timer in pending-only mode for its covered (or
 * undecided) `pending` row, through the outage
 * state's pending-row arm (`armPendingOnlyForPendingRow`), in or outside an
 * attempt; the controller's armed line, with the `pending-row` cause, is the
 * arm's line. A latched persona is never armed: one line
 * (`latchedNoArmPendingRowLine`), and false. Answers whether the timer was
 * asked to arm. Never throws.
 */
function armPendingRowWatch(key: string, ref: string): boolean {
  if (personaLatchedNow(key)) {
    console.error(latchedNoArmPendingRowLine(ref))
    return false
  }
  return armPendingOnlyForPendingRow(key)
}

/**
 * Whether persona `persona`'s own `pending` row `row` is covered: `decidePendingRowCover` (`src/pending-row.ts`) over the
 * row, whether the key is a configured persona's (`configuredReadingOf`),
 * the installed retired-key store's reading of the key now
 * (`retiredKeyReadingOf`: its in-memory mark counted as set) and the one row
 * comparison (`compareRowToPersona`, `cwd` and the `config_dir` label).
 *
 * `statusOnlySite` is true for a site that read the row with `status` only
 * and then one `get` for this comparison (the read-and-step entry: the
 * restart path's deferral and its re-probe, a pending-only retry). There,
 * a persona working directory with no real path leaves the `cwd` condition
 * unresolved whatever the row's `cwd` is (`pendingRowComparisonFor`), and
 * `decidePendingRowCover` is told the site is status-only, so a working
 * directory or `claude_config_dir` that cannot be resolved leaves the row
 * undecided before any mismatch is checked, and the next read decides
 * the lexical comparison never
 * makes it covered. The collision ladder passes false: its own `cwd` guard
 * has run before its `pending` branch, and a `cwd` mismatch is checked
 * first. Answers the decision. Never throws.
 *
 * A row whose own `agent` is not the persona's configured Agent (an Agent
 * Switch confirmed but not yet launched) or cannot be read gets the Agent
 * Folder comparison as inapplicable (`configDirResolved` and
 * `configDirMatches` undefined, from `compareRowToPersona`): never an Agent
 * Folder that failed to resolve nor a `config_dir` mismatch, so the switch
 * alone neither holds the row nor replaces or kills it; the `cwd`, retired-key,
 * `tag_prompt` and launch-start conditions and the watch stay as they are,
 * and the persona's next Launch decides the switch. No URL is compared here.
 */
function pendingRowCoverOf(
  persona: Persona,
  row: PendingRowFields & Pick<GetResult, 'cwd' | 'labels' | 'agent'>,
  statusOnlySite: boolean,
): PendingRowCover {
  const comparison = compareRowToPersona(row, persona, spawnHomeDir(), undefined, _configDirFs)
  return decidePendingRowCover({
    row,
    ownConfigured: configuredReadingOf(persona.key).configured,
    retired: retiredKeyReadingOf(persona.key),
    comparison: statusOnlySite ? pendingRowComparisonFor(comparison) : comparison,
    statusOnlySite,
  })
}

/**
 * The row comparison a status-only site's pending-row decision reads
 * `comparison` as is while the persona's
 * working directory has a real path; otherwise its `cwd` condition is
 * unresolved (`cwdMatches` false, `cwdCheckDeferred` true), so
 * `decidePendingRowCover` answers undecided with the `cwd-unresolved`
 * reason rather than act on the lexical comparison. Pure; never throws.
 */
export function pendingRowComparisonFor(comparison: RowPersonaComparison): RowPersonaComparison {
  if (comparison.workingDirectoryResolved) return comparison
  return { ...comparison, cwdMatches: false, cwdCheckDeferred: true }
}


function pendingRowStep(
  persona: Persona,
  ref: string,
  row: PendingRowFields & Pick<GetResult, 'cwd' | 'labels' | 'agent'>,
  statusOnlySite: boolean,
): { readonly cover: PendingRowCover; readonly armed: boolean } {
  const cover = pendingRowCoverOf(persona, row, statusOnlySite)
  switch (cover.answer) {
    case PENDING_ROW_NO_LAUNCH_START:
      console.error(noLaunchStartPendingRowLine(ref))
      return { cover, armed: false }
    case PENDING_ROW_COVERED:
      return { cover, armed: armPendingRowWatch(persona.key, ref) }
    case PENDING_ROW_UNDECIDED: {
      const armed = armPendingRowWatch(persona.key, ref)
      console.error(undecidedPendingRowLine(ref, cover.reason, armed, agentProfileFor(persona.agent).agentFolder.settingKey))
      return { cover, armed }
    }
    case PENDING_ROW_NOT_COVERED:
      console.error(uncoveredPendingRowLine(ref, cover.reason))
      return { cover, armed: false }
  }
}

/**
 * The collision ladder's `pending` step for persona `run.persona`'s row `row`, read `pending`
 * (`lastRead`): the ladder's `pending` branch, and a re-read that found the
 * row `pending` (the not-resumable step; the re-read before a
 * resume site's replacement). It runs the one pending-row step
 * (`pendingRowStep`) and answers:
 *   - covered: `no-op` (counted as before), the persona's retry timer armed
 *     in pending-only mode, with no kill and no launch; at a retry of the
 *     persona's timer only (full mode, the not-resumable re-read
 *     included), the pending-row rule's one run of that retry on the row
 *     read (`runPendingRowRuleAtRetry`, P's own launch in flight not
 *     blocking it), whose answer `ladderResultOfRuleAnswer` maps; from any
 *     other origin (the start pass, an apply's bring-up, a restart timer, a
 * human-triggered restart) no rule run;
 * - not covered (a retired key's old life before its new life, a
 *     `cwd` that differs from the persona's working directory by real path,
 *     a `config_dir` label missing or different): the replace step
 *     (`replacePersonaRow`) sends it through the live-row sequence, with the
 *     conversation not kept and alert context `recovery` (the retired-key
 *     flag set for an old life), which waits until G past its launch start
 *     and ends in a reuse spawn of the same id: `sequence-waiting`;
 *   - undecided: the timer armed the same; a `claude_config_dir` that cannot
 *     be resolved also keeps its deferral (`deferForUnresolvedConfigDir`,
 * `deferred`), and a `cwd` that cannot be compared answers
 *     `no-op`;
 *   - no launch start: `latched` (the collision `get` or re-read latched the
 *     persona first, so the ladder does not reach here for such a row).
 * Never throws.
 */
async function ladderPendingRowStep(run: LadderRun, row: GetResult, lastRead: LatchRowState): Promise<SpawnPersonaResult> {
  const { persona, ref } = run
  const { key } = persona
  const { cover } = pendingRowStep(persona, ref, row, false)
  switch (cover.answer) {
    case PENDING_ROW_NO_LAUNCH_START:
      return { key, action: 'latched' }
    case PENDING_ROW_NOT_COVERED:
      return replacePersonaRow(
        run,
        lastRead,
        pendingRowNotCoveredWhy(cover.reason),
        cover.reason === PENDING_ROW_REASON_RETIRED_OLD_LIFE ? true : undefined,
      )
    case PENDING_ROW_UNDECIDED:
      if (cover.reason === PENDING_ROW_REASON_CONFIG_DIR_UNRESOLVED) return deferForUnresolvedConfigDir(persona, ref)
      return { key, action: 'no-op' }
    case PENDING_ROW_COVERED: {
      console.error(`[slack] spawnForPersona: no action — state=${AGENT_DIRECTOR_PENDING_STATE} for ${ref}`)
      // at a retry of P's timer (full mode), the rule's one
      // run of that retry; from any other origin the arm above only.
      const ruled = await runPendingRowRuleAtRetry(persona, pendingRowRuleRowOf(row), { withinOwnLaunch: true })
      return ruled === undefined ? { key, action: 'no-op' } : ladderResultOfRuleAnswer(key, ref, ruled)
    }
  }
}

/**
 * The collision ladder's result for the pending-row rule's answer at its
 * `pending` step, for persona `key`
 * (`ref`):
 *   - a refusal, the held post or a row the rule read live: `no-op`, as for
 *     a covered row (nothing counted, no kill and no launch);
 *   - a latch: `latched`;
 *   - a row the rule read gone, or a `get` it had refused: `retrying`, with
 *     one line: nothing is launched in this attempt (the launch never goes
 *     over a row it has not read since), and the retry timer, armed in
 *     pending-only mode by the step, owns the persona, so its next retry
 *     reads the row and hands a gone row to the restart path's decision;
 *   - the own-launch branch's abort: `sequence-waiting` for a sequence it
 *     started, `latched` for a latch, `no-op` otherwise.
 * Logs the gone line only. Pure but for that line.
 */
function ladderResultOfRuleAnswer(key: string, ref: string, ruled: PendingRowRuleAnswer): SpawnPersonaResult {
  switch (ruled.kind) {
    case PENDING_ROW_RULE_SKIPPED:
      return { key, action: 'deferred' }
    case PENDING_ROW_RULE_REFUSAL:
    case PENDING_ROW_RULE_HELD:
    case PENDING_ROW_RULE_LIVE:
      return { key, action: 'no-op' }
    case PENDING_ROW_RULE_LATCHED:
      return { key, action: 'latched' }
    case PENDING_ROW_RULE_GONE:
    case PENDING_ROW_RULE_READ_REFUSED:
      console.error(ladderRuleRetryingLine(ref, describePendingRowRuleAnswer(ruled)))
      return { key, action: SPAWN_ACTION_RETRYING }
    case PENDING_ROW_RULE_RELAUNCH:
      switch (ruled.answer.kind) {
        case PENDING_ROW_RELAUNCH_SEQUENCE_STARTED:
          return { key, action: 'sequence-waiting' }
        case PENDING_ROW_RELAUNCH_LATCHED:
          return { key, action: 'latched' }
        case PENDING_ROW_RELAUNCH_KEPT:
          return { key, action: 'no-op' }
      }
  }
}

/** The ladder's line when the pending-row rule at its `pending` step read the row gone, or its `get` was refused: nothing launched now; the retry timer owns the persona. */
export function ladderRuleRetryingLine(ref: string, answer: string): string {
  return `[slack] spawnForPersona: the pending-row rule for ${ref} answered ${answer} — nothing launched in this attempt; answering ${SPAWN_ACTION_RETRYING}, its retry timer owns it and its next retry reads the row`
}


export async function readAndStepPendingRow(persona: Persona): Promise<PendingRowStepAnswer> {
  const { key } = persona
  const ref = personaRef(persona)
  const read = await readPersonaOwnRow(key, { ...PENDING_ROW_STEP_GET_SITE, ref })
  if (read.kind === OWN_ROW_READ_SKIPPED) return { kind: PENDING_ROW_STEP_SKIPPED }
  if (read.kind === OWN_ROW_READ_LATCHED) return { kind: PENDING_ROW_STEP_LATCHED }
  if (read.kind === OWN_ROW_READ_ABSENT) return { kind: PENDING_ROW_STEP_NO_ROW }
  if (read.kind === OWN_ROW_READ_REFUSED) return { kind: PENDING_ROW_STEP_REFUSED, error: read.error }
  if (read.latched) return { kind: PENDING_ROW_STEP_LATCHED }
  if (latchedAfterOwnRowRead(key, PENDING_ROW_STEP_GET_SITE.site, PENDING_ROW_STEP_GET_SITE.what, ref)) {
    return { kind: PENDING_ROW_STEP_LATCHED }
  }
  const { row } = read
  if (row.state !== AGENT_DIRECTOR_PENDING_STATE) return { kind: PENDING_ROW_STEP_NOT_PENDING, state: row.state }
  const { cover, armed } = pendingRowStep(persona, ref, row, true)
  switch (cover.answer) {
    case PENDING_ROW_NO_LAUNCH_START:
      return { kind: PENDING_ROW_STEP_LATCHED }
    case PENDING_ROW_COVERED:
      return { kind: PENDING_ROW_COVERED, armed, row: pendingRowRuleRowOf(row) }
    case PENDING_ROW_UNDECIDED:
      return { kind: PENDING_ROW_UNDECIDED, reason: cover.reason, armed }
    case PENDING_ROW_NOT_COVERED: {
      const { startAnswer } = startRecoverySequence(
        { persona, ref },
        latchRowStateRead(AGENT_DIRECTOR_PENDING_STATE),
        false,
        cover.reason === PENDING_ROW_REASON_RETIRED_OLD_LIFE,
        row.labels?.tag_prompt !== '1',
      )
      console.error(`${PENDING_ROW_STEP_LOG_PREFIX} ${ref}'s live-row sequence start answered ${startAnswer}; no other call, nothing counted`)
      return { kind: PENDING_ROW_NOT_COVERED, reason: cover.reason, startAnswer }
    }
  }
}

/**
 * The pending-only retry's pending-row step (`FullModeRetryDeps.stepPendingRow`,
 * bound in `main()`) for persona `key`, whose
 * applied persona is `persona`: the read-and-step entry
 * (`readAndStepPendingRow`), its answer mapped for the retry action:
 *   - covered (the timer armed pending-only): the pending-row rule's one run
 *     of this retry on the row the `get` read (`runPendingRowRuleAtRetry`),
 *     its answer mapped by `pendingStepOfRuleAnswer`; with no rule
 *     installed, `kept`;
 *   - undecided (the timer armed pending-only, no rule run) or a refused
 *     read: `kept`;
 *   - not covered with the sequence started or already running:
 *     `sequence-started`; with nothing started (`held`, `closed`,
 *     `not-installed`): `kept`;
 *   - latched: `latched`;
 *   - another state: `row` with that state; no row: `row` with
 *     `UNAVAILABLE_RETRY_ROW_ABSENT`.
 * A persona that is not applied (`persona` undefined, or another key's)
 * reads nothing and answers `kept`; the retry action stops for it on its
 * own check. Never throws.
 */
export async function retryPendingRowStep(key: string, persona: Persona | undefined): Promise<UnavailableRetryPendingStep> {
  if (persona === undefined || persona.key !== key) return { kind: UNAVAILABLE_RETRY_PENDING_STEP_KEPT }
  const answer = await readAndStepPendingRow(persona)
  switch (answer.kind) {
    case PENDING_ROW_COVERED: {
      const ruled = await runPendingRowRuleAtRetry(persona, answer.row)
      return ruled === undefined ? { kind: UNAVAILABLE_RETRY_PENDING_STEP_KEPT } : pendingStepOfRuleAnswer(ruled)
    }
    case PENDING_ROW_UNDECIDED:
    case PENDING_ROW_STEP_REFUSED:
      return { kind: UNAVAILABLE_RETRY_PENDING_STEP_KEPT }
    case PENDING_ROW_STEP_SKIPPED:
      return { kind: 'skipped' }
    case PENDING_ROW_NOT_COVERED:
      return answer.startAnswer === LIVE_ROW_START_STARTED || answer.startAnswer === LIVE_ROW_START_ALREADY_RUNNING
        ? { kind: UNAVAILABLE_RETRY_PENDING_STEP_SEQUENCE_STARTED }
        : { kind: UNAVAILABLE_RETRY_PENDING_STEP_KEPT }
    case PENDING_ROW_STEP_LATCHED:
      return { kind: UNAVAILABLE_RETRY_PENDING_STEP_LATCHED }
    case PENDING_ROW_STEP_NOT_PENDING:
      return { kind: UNAVAILABLE_RETRY_PENDING_STEP_ROW, state: answer.state }
    case PENDING_ROW_STEP_NO_ROW:
      return { kind: UNAVAILABLE_RETRY_PENDING_STEP_ROW, state: UNAVAILABLE_RETRY_ROW_ABSENT }
  }
}

// ---------------------------------------------------------------------------
// The pending-row rule: its production dependencies, its one instance and
// where it runs
// ---------------------------------------------------------------------------

/** The row read the pending-row rule runs on, from a row read `pending` (its state and raw launch start). Pure. */
function pendingRowRuleRowOf(row: PendingRowFields): PendingRowRuleRow {
  return { state: row.state, launchStartedAt: pendingLaunchStartOf(row) }
}

/** What `main()` gives the pending-row rule's dependency builder (`buildPendingRowRuleDeps`). */
export interface PendingRowRuleDepsInput {
  /** The applied persona with this key, read at each call (production: `getAppliedPersona`); the old-life hold gate reads it. */
  readonly appliedPersona: (key: string) => Persona | undefined
  /**
   * The server's one notice episodes instance, the stuck-launch posters' and
   * the abort's per-episode state's (production: `main()`'s notice
   * episodes). Absent: the stuck-launch episodes installed with
   * `setStuckLaunchEpisodes`, read at each post.
   */
  readonly episodes?: StuckLaunchPostEpisodes & StuckLaunchAbortEpisodes
  /** Receives the rule's lines and its poster's (default: the server log). */
  readonly log?: (line: string) => void
  /** The wait between the abort kill's tries (default: `KILL_RETRY_SYSTEM_CLOCK`). */
  readonly killRetryWait?: KillRetryWait
  /** The kill-failure alerts the abort kill raises through (default: the installed ones, `setKillFailureAlerts`). */
  readonly killFailureAlerts?: KillFailureAlerts
}

/**
 * Whether persona `key`'s working directory is held for an old life, for
 * the pending-row rule's gate: its own row held
 * (`isOwnRowOldLifeHeld`), or a hold on its working directory, through the
 * old-life hold step the restart path's hook uses (`oldLifeHoldStep`, at
 * `PENDING_ROW_RULE_SITE`), which records the persona as waiting, starts the
 * hold's wait and arms its retry timer, as does for any persona it
 * holds back. A persona that is not applied is not held here. Never throws.
 */
function pendingRowRuleHeldForOldLife(key: string, appliedPersona: (key: string) => Persona | undefined): boolean {
  if (isOwnRowOldLifeHeld(key)) return true
  const persona = appliedPersona(key)
  return persona !== undefined && oldLifeHoldStep(persona, PENDING_ROW_RULE_SITE)
}

/** The step-2 `find-missing` run of the pending-row rule for persona `key`: one bypassing run, its key as the next-step `get`, read against `pending`. Never throws. */
async function runPendingRowRuleFindMissing(key: string): Promise<PendingRowRunPlacement> {
  const answer = await bypassingFindMissingSweep(key, PENDING_ROW_RULE_SITE, key)
  if (answer === FIND_MISSING_REFUSED) return PENDING_ROW_RUN_REFUSED
  if (answer === FIND_MISSING_LATCHED) return PENDING_ROW_RUN_LATCHED
  if (answer === undefined) return PENDING_ROW_RUN_FAILED
  switch (readFindMissingRow(answer, personaInstanceId(key), AGENT_DIRECTOR_PENDING_STATE)) {
    case FIND_MISSING_ROW_MARKED_MISSING:
      return PENDING_ROW_RUN_MARKED_MISSING
    case FIND_MISSING_ROW_LEFT_LIVE:
      return PENDING_ROW_RUN_LEFT_LIVE
    case FIND_MISSING_ROW_NOT_JUDGED:
      return PENDING_ROW_RUN_NOT_JUDGED
    case FIND_MISSING_ROW_JUDGED_ALIVE:
      return PENDING_ROW_RUN_JUDGED_ALIVE
  }
}

/** The step-2 `get` of the pending-row rule: one `get` of persona `key`'s own row through the shared own-row read (its note, launch-start and UNUSABLE NAME latches applying). Never throws. */
async function readPendingRowRuleRow(key: string, ref: string): Promise<PendingRowRuleGet> {
  const read = await readPersonaOwnRow(key, { ...PENDING_ROW_RULE_GET_SITE, ref })
  if (read.kind === OWN_ROW_READ_SKIPPED) return { kind: PENDING_ROW_GET_SKIPPED }
  switch (read.kind) {
    case OWN_ROW_READ_ROW:
      if (read.latched) return { kind: PENDING_ROW_GET_LATCHED }
      return { kind: PENDING_ROW_GET_ROW, state: read.row.state, launchStartedAt: pendingLaunchStartOf(read.row) }
    case OWN_ROW_READ_ABSENT:
      return { kind: PENDING_ROW_GET_ABSENT }
    case OWN_ROW_READ_LATCHED:
      return { kind: PENDING_ROW_GET_LATCHED }
    case OWN_ROW_READ_REFUSED:
      return { kind: PENDING_ROW_GET_REFUSED, error: read.error }
  }
}

/** The line for a held post with no episodes instance to post through: nothing posted. */
export function pendingRowRuleNoEpisodesLine(key: string): string {
  return `[slack] pending-row: persona=${key} stuck-launch held text not posted — no notice episodes are installed`
}

/** The line for a relaunching post with no episodes instance to post through: nothing posted, and so no abort. */
export function pendingRowRuleNoEpisodesRelaunchingLine(key: string): string {
  return `[slack] pending-row: persona=${key} stuck-launch relaunching text not posted — no notice episodes are installed, so no abort is made`
}

// ---------------------------------------------------------------------------
// sequence
// ---------------------------------------------------------------------------

/** The abort kill's site: the head of its tries', reads' and latch lines (`[slack] <site>: …`). */
export const STUCK_LAUNCH_ABORT_SITE = 'pendingRowRule stuck-launch abort'

/** What `abortKillOwnStuckLaunch` is given. */
export interface StuckLaunchAbortKillOptions {
  /** The wait between tries (production: `KILL_RETRY_SYSTEM_CLOCK`; a test passes its fake clock). */
  readonly clock: KillRetryWait
  /** The kill-failure alerts (default: the installed ones, `setKillFailureAlerts`). */
  readonly alerts?: KillFailureAlerts
}

/**
 * The abort's one checked kill of persona `key`'s own row, inside the launch or recovery attempt
 * the pending-row rule runs in:
 *   - the bounded retry over the checked kill (`retryPersonaKill`): the row
 *     read `pending` (`killRetrySeedOfState`), so up to 3 tries 2 s apart on
 * UNAVAILABLE, each a tmux-touching kill (`rowReadLive`), the
 *     shared own-row `status` read between tries (a CONFIG answer there
 *     raises `ad-config-malformed` and, the row last read `pending`, ends the
 * tries with no further kill), the server's keep-going check
 *     (P latched, not up or torn down, or a shutdown, stop the tries), on
 *     `options.clock`. None of the old-life wait's or the CLI's options
 *     (`holdEnded`, `configReadEndsTries`, `goneIsFailure`) applies, and the
 *     restart path's one-try seed is never used;
 *   - a CONFLICT ("not this launch's session") latches P through the latch's
 *     CONFLICT entry with the refused operation "P's next check or recovery"
 *     and the recorded state `pending`, and an UNUSABLE NAME through the
 *     unusable-name entry (`latchOnKillOutcomeAt`): never tried again;
 *   - then the kill-failure alert the tries decided
 *     (`raisePersonaKillFailureAlert`, context 'stuck-launch abort'): the
 *     ordinary version for `ErrTmuxKillFailed` after its tries, the survivor
 *     version after a survivor-naming failure that a success followed, and,
 *     after a survivor-naming failure, the ordinary version on any
 * non-success; for tries stop rule stopped, neither version,
 *     only its one line (and, for P removed during the tries, its
 *     `persona-kill-failed` entry with no alert text).
 * Answers, by class (`src/ad-error-class.ts`):
 *   - succeeded, with `kill_sent` from agent-director's result (any success
 *     form: `kill_sent` true or false, the row or the session gone, the row
 *     read finished between tries);
 *   - kill-failed: `ErrTmuxKillFailed` stands, its tries not stopped;
 *   - latched: CONFLICT or UNUSABLE NAME latched P, a read between tries
 *     latched it, or it was latched when its tries stopped;
 *   - try-later: any other UNAVAILABLE, ENVIRONMENT (which raised
 *     `tmux-unavailable`), CONFIG (which raised `ad-config-malformed`) or
 *     UNCLASSIFIED (reported by the kill as any in an attempt);
 * - stopped: tries stop rule stopped (P not latched), or an
 *     `ErrInvalidFlags` whose version re-check stops the server.
 * No delete and no launch follows any answer here. No new `getClient()`
 * site: every call goes through `withOutageDetection` inside the shared
 * entries. Never throws or rejects.
 *
 * the bounded retry holds the persona's resumed launch out of the
 * resumed-launch rule while it runs (`withResumeHeldForOwnKill`): the abort's
 * own kill ends that launch, which is no failed resume, so a kill that ended
 * it forgets its record with nothing counted, and one that did not leaves the
 * record for a later read.
 */
export async function abortKillOwnStuckLaunch(
  key: string,
  ref: string,
  options: StuckLaunchAbortKillOptions,
): Promise<StuckLaunchAbortKillAnswer> {
  const site = STUCK_LAUNCH_ABORT_SITE
  const retried = await retryPersonaKill(key, {
    rowReadLive: true,
    lastRead: killRetrySeedOfState(AGENT_DIRECTOR_PENDING_STATE),
    site,
    ref,
    clock: options.clock,
  })
  const { outcome } = retried
  const description = describeKillOutcome(outcome)
  const raise = (): void =>
    raisePersonaKillFailureAlert(key, retried, site, ref, KILL_FAILURE_CONTEXT_STUCK_LAUNCH_ABORT, options.alerts)
  if (killRetryStopped(retried)) {
    raise()
    const latched = retried.end === KILL_RETRY_END_READ_LATCHED || personaLatchedNow(key)
    return latched
      ? { kind: STUCK_LAUNCH_ABORT_KILL_LATCHED, description }
      : { kind: STUCK_LAUNCH_ABORT_KILL_STOPPED, description }
  }
  if (killOutcomeStopsServer(outcome)) {
    raise()
    return { kind: STUCK_LAUNCH_ABORT_KILL_STOPPED, description }
  }
  if (outcome.kind !== KILL_OUTCOME_NOT_KILLED) {
    // a survivor version is raised before the sequence.
    raise()
    return outcome.kind === KILL_OUTCOME_KILLED && outcome.killSent !== undefined
      ? { kind: STUCK_LAUNCH_ABORT_KILL_SUCCEEDED, killSent: outcome.killSent, description }
      : { kind: STUCK_LAUNCH_ABORT_KILL_SUCCEEDED, description }
  }
  // the outcome's own handling first, then the alert.
  const latched = await latchOnKillOutcomeAt(key, outcome, site, ref, latchRowStateRead(AGENT_DIRECTOR_PENDING_STATE))
  raise()
  if (latched) return { kind: STUCK_LAUNCH_ABORT_KILL_LATCHED, description }
  if (outcome.errorClass === AD_ERROR_CLASS_UNAVAILABLE && outcome.killFailed) return { kind: STUCK_LAUNCH_ABORT_KILL_FAILED, description }
  return { kind: STUCK_LAUNCH_ABORT_KILL_TRY_LATER, errorClass: outcome.errorClass, description }
}

/**
 * Start persona `key`'s live-row sequence after the abort's own kill through the start entry
 * (`startLiveRowSequence`): entry at step 2 (`LIVE_ROW_SEQUENCE_ENTRY_GET`),
 * the state last read `pending`, the conversation kept (a row with a session
 * id ends in `resume`, any other in a reuse spawn), ending in a launch, alert
 * context 'stuck-launch abort'. The start entry sets the retired-key flag
 * for a recorded key and answers held for a persona held on
 * `ErrInvalidFlags`. The sequence's launch passes `isStartup: false`, as
 * every sequence launch does (`launchForLiveRowSequence`). Answers whether
 * it started, with the start entry's answer otherwise. Never throws.
 */
export function startStuckLaunchAbortSequence(key: string, ref: string): StuckLaunchAbortSequenceStart {
  try {
    const answer = startLiveRowSequence({
      key,
      ref,
      instanceId: personaInstanceId(key),
      lastReadState: AGENT_DIRECTOR_PENDING_STATE,
      entryStep: LIVE_ROW_SEQUENCE_ENTRY_GET,
      keepsConversation: true,
      retiredKey: false,
      launches: true,
      alertContext: KILL_FAILURE_CONTEXT_STUCK_LAUNCH_ABORT,
    })
    return answer === LIVE_ROW_START_STARTED
      ? { kind: STUCK_LAUNCH_ABORT_SEQUENCE_STARTED }
      : { kind: STUCK_LAUNCH_ABORT_SEQUENCE_NOT_STARTED, why: answer }
  } catch (err) {
    return { kind: STUCK_LAUNCH_ABORT_SEQUENCE_NOT_STARTED, why: `its start failed: ${describeThrownValue(err)}` }
  }
}


export function buildPendingRowRuleDeps(input: PendingRowRuleDepsInput): PendingRowRuleDeps {
  const log = input.log ?? ((line: string): void => console.error(line))
  const tmuxUnavailableRaised = (key: string): boolean => getOutageFlags(key).has('tmux-unavailable')
  const configMalformedRaised = (key: string): boolean => getOutageFlags(key).has('ad-config-malformed')
  const episodesNow = (): (StuckLaunchPostEpisodes & StuckLaunchAbortEpisodes) | undefined => input.episodes ?? stuckLaunchEpisodes
  const ownLaunch = createStuckLaunchAbort({
    log,
    isOwnLaunch: (key, launchStart) => isCscbOwnLaunch(key, launchStart),
    isLatched: (key) => personaLatchedNow(key),
    isTmuxUnavailableRaised: tmuxUnavailableRaised,
    isConfigMalformedRaised: configMalformedRaised,
    postRelaunching: (key) => {
      const episodes = episodesNow()
      if (episodes === undefined) {
        log(pendingRowRuleNoEpisodesRelaunchingLine(key))
        return STUCK_LAUNCH_POST_FAILED
      }
      return postStuckLaunchRelaunching({ episodes, tmuxUnavailableRaised, log }, key, adLaunchBoundMsInEffect())
    },
    episodes: {
      whenClosed: (key, kind, dispose) => episodesNow()?.whenClosed(key, kind, dispose) === true,
    },
    abortKill: (key, ref) =>
      abortKillOwnStuckLaunch(key, ref, {
        clock: input.killRetryWait ?? KILL_RETRY_SYSTEM_CLOCK,
        ...(input.killFailureAlerts === undefined ? {} : { alerts: input.killFailureAlerts }),
      }),
    startSequence: (key, ref) => startStuckLaunchAbortSequence(key, ref),
  })
  return {
    now: () => _now(),
    log,
    isLatched: (key) => personaLatchedNow(key),
    retryBlockedBy: (key, withinOwnLaunch) => retryBlockCauseOf(key, withinOwnLaunch),
    isHeldForOldLife: (key) => pendingRowRuleHeldForOldLife(key, input.appliedPersona),
    launchMetNotInteractive: (key, launchStart) => launchMetSendKeysNotInteractive(key, launchStart),
    runFindMissing: (key) => runPendingRowRuleFindMissing(key),
    readRow: (key, ref) => readPendingRowRuleRow(key, ref),
    isTmuxUnavailableRaised: tmuxUnavailableRaised,
    isConfigMalformedRaised: configMalformedRaised,
    postHeld: (key, launchStart, metNotInteractive) => {
      const episodes = episodesNow()
      if (episodes === undefined) {
        log(pendingRowRuleNoEpisodesLine(key))
        return STUCK_LAUNCH_POST_FAILED
      }
      return postStuckLaunchHeld({ episodes, tmuxUnavailableRaised, log }, key, launchStart, metNotInteractive)
    },
    ownLaunch,
  }
}

/** What `main()` installs: the one pending-row rule instance and P's lifecycle serializer. */
export interface PendingRowRuleInstall {
  /** The rule, built through `createPendingRowRule` over `buildPendingRowRuleDeps`. */
  readonly rule: PendingRowRule

  readonly serialize?: PersonaSerialize

  readonly gate?: RetryRunGateDeps
}


let pendingRowRule: PendingRowRuleInstall | undefined

/** Install the pending-row rule (production: `main()`), or remove it with undefined. */
export function setPendingRowRule(install: PendingRowRuleInstall | undefined): void {
  pendingRowRule = install
}

/** Test-only seam: remove any installed pending-row rule. */
export function _resetPendingRowRule(): void {
  pendingRowRule = undefined
}

/** The line for a retry that would run the pending-row rule with none installed: the pending-only arm only. */
export function pendingRowRuleNotInstalledLine(ref: string): string {
  return `[slack] pending-row: ${ref}: no pending-row rule is installed — its covered pending row keeps its pending-only arm only; no lap, run or post`
}

/** The line for a second rule run asked in one retry of the persona's timer: none is made. */
export function pendingRowRuleAlreadyRanLine(ref: string): string {
  return `[slack] pending-row: ${ref}: the pending-row rule already ran in this retry — no second lap, run or post`
}

/**
 * Run the pending-row rule once for persona `persona` at a retry of its
 * retry timer, on `row`, the covered `pending` row
 * the caller's read holds: the pending-only retry's step
 * (`retryPendingRowStep`), the restart path's deferral (`deferPendingRow`,
 * `src/server.ts`) and the collision ladder's `pending` step
 * (`ladderPendingRowStep`, `withinOwnLaunch`), the not-resumable re-read
 * included. Only inside a retry of the persona's timer, in either mode
 * (`isInsideTimerRetry`): reached from any other origin (the start pass, an
 * apply's bring-up, a restart timer, a human-triggered restart, the
 * hand-off run after a pending-only stop) it answers `undefined` with no
 * call and no line, so the site keeps its pending-only arm only. At most once per retry
 * (`claimTimerRetryRuleRun`): a second site reached in the same retry gets
 * `undefined` with one line. With no rule installed, `undefined` with one
 * line. Otherwise the rule's answer. Never throws.
 */
export async function runPendingRowRuleAtRetry(
  persona: Persona,
  row: PendingRowRuleRow,
  options: { readonly withinOwnLaunch?: boolean } = {},
): Promise<PendingRowRuleAnswer | undefined> {
  const { key } = persona
  if (!isInsideTimerRetry(key)) return undefined
  const ref = personaRef(persona)
  const installed = pendingRowRule
  if (installed === undefined) {
    console.error(pendingRowRuleNotInstalledLine(ref))
    return undefined
  }
  if (!claimTimerRetryRuleRun(key)) {
    console.error(pendingRowRuleAlreadyRanLine(ref))
    return undefined
  }
  return installed.rule.run({
    key,
    ref,
    row,
    origin: PENDING_ROW_RULE_ORIGIN_RETRY,
    ...(options.withinOwnLaunch === true ? { withinOwnLaunch: true } : {}),
  })
}

/**
 * The pending-only retry's step answer for the pending-row rule's answer
 * a refusal, the held post or a read the `get`
 * refused keep the row `pending` (`kept`: the retry is a refusal); a row
 * the rule read gone is `row` with `ended`, `missing` or absent (the retry
 * stops and hands P to the restart path's decision); a row it read live is
 * `row` with that state (the retry stops, with no call beyond that read); a
 * latch is `latched`; the own-launch branch's abort answers
 * `sequence-started` for a sequence it started, `latched` for a latch, and
 * `kept` otherwise. Pure.
 */
export function pendingStepOfRuleAnswer(answer: PendingRowRuleAnswer): UnavailableRetryPendingStep {
  switch (answer.kind) {
    case PENDING_ROW_RULE_SKIPPED:
      return { kind: 'skipped' }
    case PENDING_ROW_RULE_REFUSAL:
    case PENDING_ROW_RULE_HELD:
    case PENDING_ROW_RULE_READ_REFUSED:
      return { kind: UNAVAILABLE_RETRY_PENDING_STEP_KEPT }
    case PENDING_ROW_RULE_GONE:
      return {
        kind: UNAVAILABLE_RETRY_PENDING_STEP_ROW,
        state: answer.state === LIVENESS_DEAD_ROW_NO_ROW ? UNAVAILABLE_RETRY_ROW_ABSENT : answer.state,
      }
    case PENDING_ROW_RULE_LIVE:
      return { kind: UNAVAILABLE_RETRY_PENDING_STEP_ROW, state: answer.state }
    case PENDING_ROW_RULE_LATCHED:
      return { kind: UNAVAILABLE_RETRY_PENDING_STEP_LATCHED }
    case PENDING_ROW_RULE_RELAUNCH:
      switch (answer.answer.kind) {
        case PENDING_ROW_RELAUNCH_SEQUENCE_STARTED:
          return { kind: UNAVAILABLE_RETRY_PENDING_STEP_SEQUENCE_STARTED }
        case PENDING_ROW_RELAUNCH_LATCHED:
          return { kind: UNAVAILABLE_RETRY_PENDING_STEP_LATCHED }
        case PENDING_ROW_RELAUNCH_KEPT:
          return { kind: UNAVAILABLE_RETRY_PENDING_STEP_KEPT }
      }
  }
}

// ---------------------------------------------------------------------------
// A resume site's replacement
// ---------------------------------------------------------------------------

/**
 * The line of a resume site's replacement that read the row again first
 * (`replaceAtResumeSite`):
 * `[slack] spawnForPersona: replacing the row of <ref> (<why>; last read <state>; <describeDeadEvidence>) — the path holds no dead evidence, so the row is read again first: re-read: <re-read> — <outcome>`
 */
export function replaceRereadLine(
  ref: string,
  replacing: string,
  lastRead: LatchRowState,
  evidence: CarriedDeadEvidence,
  reread: PersonaRowReread,
  outcome: string,
): string {
  return `[slack] spawnForPersona: replacing the row of ${ref} (${replacing}; last read ${describeLatchRowState(lastRead)}; ${describeDeadEvidence(evidence)}) — the path holds no dead evidence, so the row is read again first: re-read: ${describePersonaRowReread(reread)} — ${outcome}`
}

/** What the re-read before a resume site's replacement is called in its lines. */
export const REPLACE_REREAD_WHAT = 'get before replacing'

/** The outcome of a refused re-read before a resume site's replacement. */
export const REPLACE_REREAD_REFUSED_OUTCOME = 'the read was refused: answering the refusal result; nothing more is called'

/** The outcome of a finished re-read before a resume site's replacement. */
export const REPLACE_REREAD_FINISHED_OUTCOME = "the row is finished: the replace step's reuse spawn of the same id"

/** The outcome of a `pending` re-read before a resume site's replacement. */
export const REPLACE_REREAD_PENDING_OUTCOME = "a launch in progress: no live-row sequence of its own; the ladder's pending step decides"

/**
 * A replacement at `resumeOrFreshSpawn` (`replacing` says why:
 * `resume_enabled` false, a `config_dir` label missing or different, Start
 * Values that differ), deciding on `lastRead`, the row state the path last read, and
 * the dead evidence the path holds (`deadEvidence`). A dead-session verdict
 * that is not dead evidence (`row-not-interactive`, or none carried) never
 * by itself leads to a kill, a delete or a live-row sequence: the row may have finished since, or be `pending` under another
 * process's launch, so its earlier live read is not acted on.
 *   - Last read finished (`ended`, `missing`, no row), or the path holds
 *     dead evidence: the replace step as it is (`replacePersonaRow`): a
 *     finished row's reuse spawn of the same id; a live row's live-row
 *     sequence, with the conversation not kept, ending in that reuse spawn.
 *   - Last read live and no dead evidence: one re-read of the row through
 *     the shared own-row read (`rereadPersonaRow`, its latch and error rows
 *     applying), and the fresh state decides; this never starts the
 *     sequence itself:
 *       - the read latched the persona: `latched`;
 *       - the read was refused: the refusal result (`failed`; the `get`
 *         armed its read-error cause, so the launch answers `retrying`);
 *       - `ended`, `missing` or no row: the replace step with the re-read
 *         state, so its reuse spawn of the same id;
 *       - `pending`: the ladder's `pending` step (`ladderPendingRowStep`): a
 *         covered row is left (`no-op`, the persona's retry timer armed in
 *         pending-only mode); a row that is not covered (a
 * `config_dir` mismatch) gets sequence there;
 *       - any other live state, or a state CSCB does not know: the lost
 *         race (`lostRaceAtLadder`): nothing killed, deleted or launched,
 *         the lost-race cause armed, `retrying`.
 * One line per re-read (`replaceRereadLine`). Never throws.
 */
async function replaceAtResumeSite(
  run: LadderRun,
  lastRead: LatchRowState,
  replacing: string,
  deadEvidence: CarriedDeadEvidence,
  rowAgent?: RowAgentKind,
): Promise<SpawnPersonaResult> {
  if (lastReadIsFinished(lastRead) || isDeadEvidence(deadEvidence.source)) return replacePersonaRow(run, lastRead, replacing, undefined, rowAgent)
  const { persona, ref } = run
  const { key } = persona
  // the finished re-read's own Full Row, for the reuse's success line only; the decision stays the earlier reading's.
  let rereadRowAgent: RowAgentKind | undefined
  const reread = await rereadPersonaRow(key, ref, 'spawnForPersona', REPLACE_REREAD_WHAT, (row) => {
    rereadRowAgent = compareRowAgent(row.agent, persona.agent).kind
  })
  const log = (outcome: string): void => {
    console.error(replaceRereadLine(ref, replacing, lastRead, deadEvidence, reread, outcome))
  }
  switch (reread.kind) {
    case ROW_REREAD_SKIPPED:
      return { key, action: 'deferred' }
    case ROW_REREAD_LATCHED:
      log(REREAD_LATCHED_OUTCOME)
      return { key, action: 'latched' }
    case ROW_REREAD_REFUSED:
      log(REPLACE_REREAD_REFUSED_OUTCOME)
      return { key, action: 'failed' }
    case ROW_REREAD_FINISHED:
      log(REPLACE_REREAD_FINISHED_OUTCOME)
      // the reuse reports on the row it replaces: the re-read's own Agent
      // reading (none with no row, whose reuse is an ordinary fresh spawn).
      return replacePersonaRow(run, reread.lastRead, replacing, undefined, rereadRowAgent)
    case ROW_REREAD_PENDING:
      log(REPLACE_REREAD_PENDING_OUTCOME)
      return ladderPendingRowStep(run, reread.row, reread.lastRead)
    case ROW_REREAD_LIVE:
    case ROW_REREAD_UNKNOWN:
      return lostRaceAtLadder(key, log)
  }
}

/**
 * The line of a `resume` of persona `ref` that answered
 * `ErrInstanceIdCollision` (`resumeCollisionAt`,
 *): `failure` is the error as `describeAgentDirectorFailure` renders
 * it, and `armed` says whether the retry timer was armed with the collision
 * cause.
 */
export function resumeCollisionLine(ref: string, failure: string, armed: boolean): string {
  return `[slack] spawnForPersona: ${failure} on the resume of ${ref} — its row is live, so nothing was launched; no spawn-failure notice, nothing counted; answering retrying, the retry timer ${armed ? 'is armed' : 'could not be armed'} (cause=${UNAVAILABLE_RETRY_CAUSE_COLLISION}), and that retry's run of the restart path's decision is the get-then-act`
}

/**
 * A `resume` of persona `key` that answered `ErrInstanceIdCollision` (by
 * name), at either `resume` site (`resumeFailedAt`). agent-director's
 * `resume` has no such answer (table has no row for it), so
 * this only keeps a collision away from the spawn-failure notice:
 * a collision means the row is live, a launch in progress included, and
 * nothing was launched. As a reuse spawn's second collision, it
 * makes no further call, arms the persona's retry timer with the collision
 * cause (`reportReuseCollisionAtSite`, so the attempt records it) and
 * answers `retrying`; that retry's run of the restart path's decision is the
 * get-then-act. Nothing is counted, posted or killed; one line
 * (`resumeCollisionLine`). Never throws.
 */
function resumeCollisionAt(key: string, ref: string, err: unknown): SpawnPersonaResult {
  const armed = reportReuseCollisionAtSite(key)
  console.error(resumeCollisionLine(ref, describeAgentDirectorFailure(err), armed))
  return { key, action: SPAWN_ACTION_RETRYING }
}

/**
 * A `resume`'s failure by class, once the one `resume` outcome handler's
 * own rows have passed it (`resumeAtSite`, at `resumeOrFreshSpawn` and at
 * the live-row sequence's launch entry), with no further launch: `ErrInvalidFlags` gets one immediate version re-check
 * (`invalidFlagsUnclassifiedAt`: a stop it decides answers `failed` marked
 * `stopping`; otherwise UNCLASSIFIED through the site entry,
 *); the
 * DIRECTORY errors (`ErrCwdNotFound`, `ErrCwdNotADirectory`, by class) answer
 * `failed` quietly (the wrapper raised `cwd-unreachable`); then the refusal handling
 * (`launchRefusalAt`: a CONFLICT latches with the refused operation
 * "resume" and `lastRead`, an UNUSABLE NAME latches, a refusal answers
 * `failed`); any other error answers `failed` with one line and the
 * spawn-failure notice. An `ErrTmuxSessionCreate` (LAUNCH FAILURE, by class)
 * among those is one counted launch failure: one
 * line, the notice, a `spawn-failed` entry at start, and
 * `launchFailureResult`'s answer: nothing is killed, no spawn is made in its
 * place, and the persona's retry timer is armed at once in pending-only
 * mode, since agent-director's restore of the row may not have applied (HO
 * rev 28), so the retry's read of the row decides; the
 * result is marked `countedClass`, and `pendingOnlyArmed` when it armed.
 * An `ErrInstanceIdCollision` (by class) never reaches the notice: it takes
 * `resumeCollisionAt` first.
 * Never throws.
 */
async function resumeFailedAt(
  persona: Persona,
  err: unknown,
  isStartup: boolean,
  ref: string,
  lastRead: LastRowRead,
): Promise<SpawnPersonaResult> {
  const { key } = persona
  // a collision never reaches the spawn-failure notice.
  if (isAdErrorInstance(err, ErrInstanceIdCollision)) return resumeCollisionAt(key, ref, err)
  // the resume site gives ErrInvalidFlags no meaning: one
  // immediate version re-check, then UNCLASSIFIED.
  if (isInvalidFlagsError(err)) return invalidFlagsUnclassifiedAt(key, err, 'resume', 'resume', ref)
  // `cwd-unreachable` was raised by the resume's wrapper.
  if (classifyAdError(err).errorClass === AD_ERROR_CLASS_DIRECTORY) return { key, action: 'failed' }
  // `ErrSystemInstallDisappeared` is UNCLASSIFIED
  // (its wrapper has raised `ad-unreachable`), a refusal like the others.
  // a CONFLICT latches the persona (refused operation
  // "resume"); never a kill.
  const refused = await launchRefusalAt(key, err, 'resume', 'resume', ref, lastRead)
  // an UNAVAILABLE outcome (a launch timeout included) is
  // followed by one `get`, and no launch, in this attempt.
  if (refused) {
    return isUnavailableRefusal(refused, err)
      ? afterLaunchUnavailable({ persona, isStartup, ref, verb: 'resume', what: 'resume' }, err, refused)
      : refused
  }
  const e = err instanceof AgentDirectorError ? err : new AgentDirectorError('resume', 'UnknownError', String(err))
  const described = describeAgentDirectorFailure(e)
  if (!isLaunchFailure(err)) {
    console.error(`[slack] spawnForPersona: resume failed for ${ref}: ${described}`)
    notifySpawnFailure(key, e, isStartup)
    return { key, action: 'failed' }
  }
  console.error(`[slack] spawnForPersona: resume failed for ${ref}: ${described}${LAUNCH_FAILURE_LINE_TAIL}`)
  if (isStartup) recordStartupError(STARTUP_ERROR_SPAWN_FAILED, `resume failed for ${ref}: ${described}`)
  notifySpawnFailure(key, e, isStartup)
  return launchFailureResult(key)
}

// ---------------------------------------------------------------------------
// The one `get` after a launch's UNAVAILABLE outcome
// ---------------------------------------------------------------------------

/** Who reads, in the own-row lines of the one `get` after a launch's UNAVAILABLE outcome (`afterLaunchUnavailable`; the persona's ref is added). */
export const LAUNCH_UNAVAILABLE_GET_SITE: OwnRowReadSite = Object.freeze({
  site: 'spawnForPersona',
  what: "get after the launch's UNAVAILABLE outcome",
})

/** The step's outcome: the read latched the persona (or found it latched). */
export const LAUNCH_UNAVAILABLE_OUTCOME_LATCHED = 'the persona is latched: answering latched; nothing more is called for it'
/** The step's outcome: no row (`ErrSpawnNotFound`). */
export const LAUNCH_UNAVAILABLE_OUTCOME_NO_ROW = 'no row: nothing more in this attempt; the retry the outcome armed brings the persona up'
/** The step's outcome: the read was refused (the shared read's own error rows applied). */
export const LAUNCH_UNAVAILABLE_OUTCOME_REFUSED = 'the read was refused: nothing more in this attempt'
/** The step's outcome: the row reads `ended` or `missing`. */
export const LAUNCH_UNAVAILABLE_OUTCOME_FINISHED = 'the row is finished: nothing more in this attempt; the retry the outcome armed launches it again'
/** The step's outcome: the row reads another live state. */
export const LAUNCH_UNAVAILABLE_OUTCOME_LIVE =
  "another live state: no launch over it; the retry the outcome armed runs the restart path, whose reconnect adapter handles the row"
/** The step's outcome: the row reads a state CSCB does not know. */
export const LAUNCH_UNAVAILABLE_OUTCOME_UNKNOWN = 'a state CSCB does not know: nothing more in this attempt'


/** The step's outcome: a covered `pending` row after an UNAVAILABLE outcome that was no launch timeout. */
export const LAUNCH_UNAVAILABLE_OUTCOME_COVERED_NO_APPROVER =
  'covered: no approver after this outcome; the retry timer watches the row'
/** The step's outcome: a `pending` row whose cover is undecided. */
export const LAUNCH_UNAVAILABLE_OUTCOME_UNDECIDED = 'undecided: no approver, no sequence; the retry timer watches the row'
/** The step's outcome: a configured persona's own `pending` row with no launch start. */
export const LAUNCH_UNAVAILABLE_OUTCOME_NO_LAUNCH_START = 'no launch start: the persona latches on it; answering latched'

/** The step's outcome for a `pending` row that is not covered, started through the live-row sequence's start entry. */
export function launchUnavailableSequenceOutcome(reason: PendingRowNotCoveredReason, startAnswer: string, action: string): string {
  return `not covered (${reason}): the live-row sequence, no approver; start answered ${startAnswer} — answering ${action}`
}

/**
 * The step's line text for each launch-timeout form: CSCB's own text, picked
 * by the form, so no agent-director text reaches the line through it.
 */
const LAUNCH_TIMEOUT_FORM_TEXT: Readonly<Record<LaunchTimeoutForm, string>> = Object.freeze({
  [LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT]: `a launch timeout (${LAUNCH_TIMEOUT_FORM_CALL_TIMEOUT})`,
  [LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE]: `a launch timeout (${LAUNCH_TIMEOUT_FORM_TMUX_UNRESPONSIVE})`,
})

/**
 * How the step's line names the launch's outcome: for a launch timeout
 * (`timeoutForm`, from `launchTimeoutFormOf`) its form (`a launch timeout
 * (ErrCallTimeout)`, `a launch timeout (ErrTmuxUnresponsive)`), else
 * `UNAVAILABLE (<failure>)`, where `failure` is the outcome already rendered
 * by `describeAgentDirectorFailure`. Takes no caught error, so none reaches
 * the line except through the describer. Pure; never throws.
 */
export function launchUnavailableFormText(timeoutForm: LaunchTimeoutForm | undefined, failure: string): string {
  return timeoutForm !== undefined ? LAUNCH_TIMEOUT_FORM_TEXT[timeoutForm] : `UNAVAILABLE (${failure})`
}

/**
 * The step's one line per decision, naming the persona
 * reference, the call (`what`), the outcome's form or kind (`form`), the row
 * state the `get` read (`read`: a state through `isSafeIdentifier`, or what
 * the read found), whether the row is this launch's (with its launch start
 * only as CSCB renders it, `describeLaunchStartForLog`), and the outcome:
 *
 * [slack] spawnForPersona: one get after the <what> of <ref> ended in <form>: read <read>; this launch's row: <yes (launch start <iso>)|no> — <outcome>; no launch in this attempt
 */
export function launchUnavailableGetLine(
  ref: string,
  what: string,
  form: string,
  read: string,
  thisLaunchRow: ThisLaunchRowRecord | undefined,
  outcome: string,
): string {
  const own =
    thisLaunchRow === undefined ? 'no' : `yes (launch start ${describeLaunchStartForLog(thisLaunchRow.launchStartMs)})`
  return `[slack] spawnForPersona: one get after the ${what} of ${ref} ended in ${form}: read ${read}; this launch's row: ${own} — ${outcome}; no launch in this attempt`
}

/** What a launch call whose UNAVAILABLE outcome the step follows was. */
interface LaunchUnavailableSite {
  readonly persona: Persona

  readonly isStartup: boolean
  readonly ref: string
  /** The call's declared verb: `spawn` (plain or reuse) or `resume`. */
  readonly verb: 'spawn' | 'resume'
  /** What the step's line calls the call. */
  readonly what: string
  /**
   * Present for a reuse spawn: the store's reading of the key and its record
   * generation when the launch attempt started, for the mark
   * of a reuse that timed out but launched.
   */
  readonly reuseRetiredAtStart?: RetiredKeyAttemptStart
}

/** Whether a launch's refusal result `refused` is for an UNAVAILABLE outcome (`err`'s class), the step's trigger. Never throws. */
function isUnavailableRefusal(refused: SpawnPersonaResult, err: unknown): boolean {
  return refused.action === 'failed' && classifyAdError(err).errorClass === AD_ERROR_CLASS_UNAVAILABLE
}

/** A row state for the step's line: the state when it is a short identifier, else `unknown`. */
function launchUnavailableReadText(state: unknown): string {
  return isSafeIdentifier(state) ? state : 'unknown'
}


async function afterLaunchUnavailable(
  site: LaunchUnavailableSite,
  err: unknown,
  refused: SpawnPersonaResult,
): Promise<SpawnPersonaResult> {
  const { persona, ref, verb, what } = site
  const { key } = persona
  // The launch's own UNAVAILABLE was recorded (and armed) before this step;
  // the `get` below records its own answer in its place.
  const launchArmed = currentAttemptLastError(key)?.armed === true
  const notLaunched = (): SpawnPersonaResult =>
    launchArmed || currentAttemptLastError(key)?.armed === true ? { key, action: SPAWN_ACTION_RETRYING } : refused
  const timeoutForm = launchTimeoutFormOf(err, verb)
  const formText = launchUnavailableFormText(timeoutForm, describeAgentDirectorFailure(err))
  // inside a latch re-check of a latched persona the answer
  // gives no information, and a retry that leaves the persona latched makes
  // no further call: no `get`.
  if (isInsideLatchRecheck(key)) {
    console.error(
      `[slack] spawnForPersona: the ${what} of ${ref} ended in ${formText} inside its latch re-check — no information: no get, nothing more is called; the persona stays latched`,
    )
    return refused
  }
  const log = (read: string, thisLaunchRow: ThisLaunchRowRecord | undefined, outcome: string): void => {
    console.error(launchUnavailableGetLine(ref, what, formText, read, thisLaunchRow, outcome))
  }
  const at: OwnRowReadSite = { ...LAUNCH_UNAVAILABLE_GET_SITE, ref }
  const read = await readPersonaOwnRow(key, at)
  if (read.kind === OWN_ROW_READ_SKIPPED) return { key, action: 'deferred' }
  if (read.kind === OWN_ROW_READ_LATCHED || (read.kind === OWN_ROW_READ_ROW && read.latched)) {
    log(read.kind === OWN_ROW_READ_ROW ? launchUnavailableReadText(read.row.state) : 'an UNUSABLE NAME answer', undefined, LAUNCH_UNAVAILABLE_OUTCOME_LATCHED)
    return { key, action: 'latched' }
  }
  // the get is awaited, and the persona may have latched elsewhere meanwhile.
  if (latchedAfterOwnRowRead(key, at.site, at.what, ref)) {
    log(read.kind === OWN_ROW_READ_ROW ? launchUnavailableReadText(read.row.state) : read.kind, undefined, LAUNCH_UNAVAILABLE_OUTCOME_LATCHED)
    return { key, action: 'latched' }
  }
  if (read.kind === OWN_ROW_READ_ABSENT) {
    log('no row (ErrSpawnNotFound)', undefined, LAUNCH_UNAVAILABLE_OUTCOME_NO_ROW)
    return notLaunched()
  }
  if (read.kind === OWN_ROW_READ_REFUSED) {
    if (refusalAt(key, read.error, 'get', at.site, at.what, ref) === undefined) {
      // Not reached: every `get` error but ErrSpawnNotFound and UNUSABLE NAME is a refusal.
      console.error(`[slack] ${at.site}: ${at.what} failed for ${ref}: ${describeAdFailureForLog(read.error)} — nothing more is called`)
    }
    log('nothing (a refused read)', undefined, LAUNCH_UNAVAILABLE_OUTCOME_REFUSED)
    return notLaunched()
  }
  // The row whole, so its launch start is read.
  const row: GetResult = read.row
  const readText = launchUnavailableReadText(row.state)
  if (row.state !== AGENT_DIRECTOR_PENDING_STATE) {
    const outcome = AGENT_DIRECTOR_DEAD_STATES.has(row.state)
      ? LAUNCH_UNAVAILABLE_OUTCOME_FINISHED
      : AGENT_DIRECTOR_LIVE_STATES.has(row.state)
        ? LAUNCH_UNAVAILABLE_OUTCOME_LIVE
        : LAUNCH_UNAVAILABLE_OUTCOME_UNKNOWN
    log(readText, undefined, outcome)
    return notLaunched()
  }
  // after a launch timeout, a launch start inside the
  // call's window makes the row this launch's; a reuse of a recorded key then
  // begins its new life before the cover decision, so its row is covered.
  let thisLaunchRow: ThisLaunchRowRecord | undefined
  if (timeoutForm !== undefined) {
    const window = launchCallWindowOf(key)
    const launchStartMs = parseLaunchStart(row.launch_started_at)
    if (window !== undefined && launchStartMs !== undefined && isLaunchStartInWindow(row.launch_started_at, window)) {
      thisLaunchRow = { launchStartMs, window }
      thisLaunchRows.set(key, thisLaunchRow)
      // a timed-out launch's own row is CSCB's own launch. An
      // uncovered row may be recorded too; only the pending-row rule's step 3,
      // which runs on a covered row, reads the record.
      recordOwnLaunch(key, window, LAUNCH_CALL_END_LAUNCH_TIMEOUT, row.launch_started_at)
      if (site.reuseRetiredAtStart !== undefined) markNewLifeAfterTimedOutReuse(key, ref, site.reuseRetiredAtStart)
    }
  }
  const { cover } = pendingRowStep(persona, ref, row, false)
  switch (cover.answer) {
    case PENDING_ROW_NO_LAUNCH_START:
      log(readText, thisLaunchRow, LAUNCH_UNAVAILABLE_OUTCOME_NO_LAUNCH_START)
      return { key, action: 'latched' }
    case PENDING_ROW_UNDECIDED:
      log(readText, thisLaunchRow, LAUNCH_UNAVAILABLE_OUTCOME_UNDECIDED)
      return notLaunched()
    case PENDING_ROW_COVERED: {
      if (timeoutForm === undefined) {
        log(readText, thisLaunchRow, LAUNCH_UNAVAILABLE_OUTCOME_COVERED_NO_APPROVER)
        return notLaunched()
      }
      // started outside the launch call; its first
      // call waits until this launch has settled.
      log(readText, thisLaunchRow, LAUNCH_UNAVAILABLE_OUTCOME_COVERED_NO_APPROVER)
      return notLaunched()
    }
    case PENDING_ROW_NOT_COVERED: {
      const { startAnswer, result } = startRecoverySequence(
        { persona, ref, retiredAtStart: site.reuseRetiredAtStart },
        latchRowStateRead(AGENT_DIRECTOR_PENDING_STATE),
        false,
        cover.reason === PENDING_ROW_REASON_RETIRED_OLD_LIFE,
        row.labels?.tag_prompt !== '1',
      )
      log(readText, thisLaunchRow, launchUnavailableSequenceOutcome(cover.reason, startAnswer, result.action))
      return result
    }
  }
}

// provenance is durable in AD; this set records readiness observed during the current server run.
export const TAG_UPGRADE_WHY = 'tag_prompt marker missing'
const tagUpgradeCandidates = new Set<string>()
const tagUpgradeReads = new Map<string, Promise<TagUpgradeInspection>>()
export function isTagUpgradePending(key: string): boolean { return tagUpgradeCandidates.has(key) }
function noteTagPromptReading(key: string, row: Pick<GetResult, 'labels'>): boolean {
  const missing = row.labels?.tag_prompt !== '1'
  if (missing) tagUpgradeCandidates.add(key)
  else tagUpgradeCandidates.delete(key)
  return missing
}
let configuredPersonaForDelivery: (key: string) => Persona | undefined = () => undefined
let configuredDeliveryConfig: () => PersonaConfig | undefined = () => undefined
export function setDeliveryPersonaLookup(lookup: (key: string) => Persona | undefined, config: () => PersonaConfig | undefined = () => undefined): void { configuredPersonaForDelivery = lookup; configuredDeliveryConfig = config }

export type TagUpgradeInspection = 'current' | 'deferred' | 'replacing' | 'unreadable'

// ---------------------------------------------------------------------------
// The order of compared row reads
// ---------------------------------------------------------------------------

/**
 * A process-local, monotonic count of the points at which a compared row
 * `get` was issued or returned. It proves which of two readings is newer
 * with no agent-director field, call or timer: a `get` issued after another
 * returned read the row later.
 */
let rowReadOrder = 0

/** The next point in the order of compared row reads. */
function nextRowReadOrder(): number {
  rowReadOrder += 1
  return rowReadOrder
}

/** When one compared row `get` was issued and when it returned, in the order of compared row reads. */
export interface RowReadSpan {
  readonly issued: number
  readonly returned: number
}

/** A Full Row a decision compares, with the span of the `get` that read it. */
export interface OrderedRowReading {
  readonly row: GetResult
  readonly span: RowReadSpan
}

/**
 * What to do with a later Full Row (`candidate`, read in `span`) against the
 * row a decision already holds (`held`):
 *   - `newer`: its `get` was issued after `held`'s returned; it replaces `held`;
 *   - `older`: its `get` returned before `held`'s was issued; `held` stays;
 *   - `same`: the two `get`s overlapped, and both rows give the same Agent
 *     reading against `persona` (`sameRowAgentComparison`), labels and
 *     session; `held` stays, as either would decide alike;
 *   - `unorderable`: they overlapped and differ (or no supported persona
 *     reads them): neither may decide.
 * With no `held` reading, the candidate stands, as before. Pure; never throws.
 */
export function orderRowReadings(
  held: OrderedRowReading | undefined,
  candidate: GetResult,
  span: RowReadSpan,
  persona: Persona | undefined,
): 'newer' | 'older' | 'same' | 'unorderable' {
  if (held === undefined || span.issued > held.span.returned) return 'newer'
  if (span.returned < held.span.issued) return 'older'
  if (persona === undefined || !isSupportedPersona(persona)) return 'unorderable'
  return sameComparedFacts(held.row, candidate, persona) ? 'same' : 'unorderable'
}

/**
 * The collision ladder's `cwd` guard on the row that decides a launch
 * (`row`, compared as `comparison`), at the collision `get` and again at
 * `resumeOrFreshSpawn` for whatever row decides there. A row in another
 * directory (by real path) is never resumed, reconnected or waited on,
 * whatever its state and resume_enabled: one line, then `replace` (the
 * site's replacement for `CWD_MISMATCH_WHY`), with no row deleted. When
 * neither the working directory nor the row's cwd has a real path, the row
 * cannot be shown to be in another directory: it is kept (its instance and
 * history) and the launch fails as a spawn in a missing directory would,
 * with the cwd-unreachable notice, then restart recovery; a row whose cwd
 * resolves to an existing directory is not deferred and is replaced.
 * Undefined when the row's cwd matches.
 */
function cwdGuardAt(
  run: LadderRun,
  row: GetResult,
  comparison: Pick<RowPersonaComparison, 'cwdMatches' | 'cwdCheckDeferred'>,
  replace: () => Promise<SpawnPersonaResult>,
): SpawnPersonaResult | Promise<SpawnPersonaResult> | undefined {
  if (comparison.cwdMatches) return undefined
  const { persona, ref } = run
  if (comparison.cwdCheckDeferred) {
    console.error(
      `[slack] spawnForPersona: ${ref} working_directory=${persona.working_directory} cannot be resolved to a real path — ` +
        `keeping its row (cwd=${row.cwd || '<none>'}, state=${row.state}); the launch fails and is retried by the restart path`,
    )
    setOutageFlag(persona.key, 'cwd-unreachable', persona.working_directory)
    return { key: persona.key, action: 'failed' }
  }
  console.error(
    `[slack] spawnForPersona: ${ref} row cwd=${row.cwd || '<none>'} differs from working_directory=${persona.working_directory} (state=${row.state}) — replacing the row by a reuse spawn of the same id; nothing is deleted`,
  )
  return replace()
}

/**
 * The Full Row evidence a wait or route holds of a row: the selected
 * reading (`reading`, one real `get` with its own span), or, once two
 * readings overlapped and differ, the span both cover (`unordered`): neither
 * may decide until a reading proven newer than every reading taken in
 * replaces them. `returnedBy`, when present, is the latest point at which a
 * reading taken in returned, later than the selected reading's and the
 * covering span's: a reading that read alike with the selected one leaves it
 * selected but keeps its return point here. It bounds what is newer and is
 * no `get`'s span.
 */
export interface HeldRowEvidence {
  readonly reading?: OrderedRowReading
  readonly unordered?: RowReadSpan
  readonly returnedBy?: number
}

/** Evidence that holds a selected reading: what a launch decision takes. */
export type HeldReading = HeldRowEvidence & { readonly reading: OrderedRowReading }

/** The span from the earlier issue point of `a` and `b` to the later return point. Pure. */
function spanCovering(a: RowReadSpan, b: RowReadSpan): RowReadSpan {
  return { issued: Math.min(a.issued, b.issued), returned: Math.max(a.returned, b.returned) }
}

/** The latest point at which a reading `held` took in returned; undefined when it took in none. Pure. */
function evidenceBound(held: HeldRowEvidence): number | undefined {
  const points = [held.returnedBy, held.reading?.span.returned, held.unordered?.returned].filter((point): point is number => point !== undefined)
  return points.length === 0 ? undefined : Math.max(...points)
}

/** Evidence of `reading` and `unordered`, with `returnedBy` kept only when later than both show. Pure. */
function boundedEvidence(reading: OrderedRowReading | undefined, unordered: RowReadSpan | undefined, returnedBy: number): HeldRowEvidence {
  const shown = Math.max(reading?.span.returned ?? -Infinity, unordered?.returned ?? -Infinity)
  return {
    ...(reading === undefined ? {} : { reading }),
    ...(unordered === undefined ? {} : { unordered }),
    ...(returnedBy > shown ? { returnedBy } : {}),
  }
}

/**
 * `held` with a later Full Row (`candidate`) taken in, against `persona`:
 *   - issued after every reading taken in returned (`evidenceBound`): it is
 *     the newest, and replaces the selection;
 *   - otherwise ordered against the selected reading (`orderRowReadings`):
 *     an older one changes nothing; an alike one (overlapping the selected
 *     reading, or one read alike with it) keeps the selection, its return
 *     point kept in `returnedBy`; one that differs leaves the evidence
 *     unordered.
 * Unordered evidence ignores a reading older than both and stays unordered
 * for any other that is not newer than every reading taken in. No
 * candidate: `held`. Pure; never throws.
 */
export function foldRowReading(held: HeldRowEvidence, candidate: OrderedRowReading | undefined, persona: Persona | undefined): HeldRowEvidence {
  if (candidate === undefined) return held
  const { span } = candidate
  const bound = evidenceBound(held)
  if (bound === undefined || span.issued > bound) return { reading: candidate }
  const returnedBy = Math.max(bound, span.returned)
  if (held.unordered !== undefined) {
    if (span.returned < held.unordered.issued) return held
    return boundedEvidence(held.reading, spanCovering(held.unordered, span), returnedBy)
  }
  const selected = held.reading
  if (selected === undefined) return { reading: candidate }
  const alike = (): boolean => persona !== undefined && isSupportedPersona(persona) && sameComparedFacts(selected.row, candidate.row, persona)
  switch (orderRowReadings(selected, candidate.row, span, persona)) {
    case 'older':
      return held
    case 'same':
      return boundedEvidence(selected, undefined, returnedBy)
    case 'unorderable':
      return boundedEvidence(selected, spanCovering(selected.span, span), returnedBy)
    case 'newer':
      // issued after the selected reading returned but not after the bound: it
      // overlaps a reading taken in as alike with the selected one, so it
      // decides only when it reads alike too.
      return alike() ? boundedEvidence(selected, undefined, returnedBy) : boundedEvidence(selected, spanCovering(selected.span, span), returnedBy)
  }
}

/**
 * The evidence a dead-session route hands on: `held`, with the answer's own
 * Full Row and span selected when it carries them (the reconnect's `get`s
 * and the wait's selection are issued after `held`'s), and the answer's
 * bound (`readsReturnedBy`) kept. Pure.
 */
function evidenceAfter(
  held: HeldReading,
  answer: { readonly row?: GetResult; readonly rowSpan?: RowReadSpan; readonly readsReturnedBy?: number },
): HeldReading {
  const reading = answer.row !== undefined && answer.rowSpan !== undefined ? { row: answer.row, span: answer.rowSpan } : held.reading
  const points = [evidenceBound(held), answer.rowSpan?.returned, answer.readsReturnedBy].filter((point): point is number => point !== undefined)
  const bounded = boundedEvidence(reading, undefined, Math.max(...points))
  return { ...bounded, reading }
}

/** Whether two rows give `persona` the same Agent reading, labels, session and cwd: every fact the guards before a resume read. Pure. */
function sameComparedFacts(a: GetResult, b: GetResult, persona: Persona): boolean {
  if (!sameRowAgentComparison(compareRowAgent(a.agent, persona.agent), compareRowAgent(b.agent, persona.agent))) return false
  if (a.session_id !== b.session_id) return false
  if (a.cwd !== b.cwd) return false
  const aLabels = a.labels ?? {}, bLabels = b.labels ?? {}
  const keys = new Set([...Object.keys(aLabels), ...Object.keys(bLabels)])
  for (const label of keys) if (aLabels[label] !== bLabels[label]) return false
  return true
}

/** What a shared inspection's one `get` read: its Full Row and the `get`'s span, once it read one. */
interface TagUpgradeReading {
  row?: GetResult
  span?: RowReadSpan
}

/**
 * The Full Row each shared inspection's one `get` returned, with that
 * `get`'s span, by its promise, so every caller relying on that
 * inspection's answer, a joining one included, can be told the same
 * reading and order it.
 */
const tagUpgradeRows = new WeakMap<Promise<TagUpgradeInspection>, TagUpgradeReading>()

/** Tell `onRow` the Full Row and span `holder` records, when there is one. A sink's failure changes nothing. Never throws. */
function tellTagUpgradeRow(holder: TagUpgradeReading | undefined, onRow: ((row: GetResult, span: RowReadSpan) => void) | undefined): void {
  if (holder?.row === undefined || holder.span === undefined || onRow === undefined) return
  try { onRow(holder.row, holder.span) } catch { /* a sink's failure changes nothing about the inspection */ }
}

/**
 * Shared reader for health/restart and . It always re-reads provenance before replacement.
 * `onRow`, when given, is told the Full Row the inspection's one `get`
 * returned, with that `get`'s span in the order of compared row reads:
 * this call's own, or, for a call that joins an inspection already in
 * flight, that inspection's, before the call's answer settles. A caller
 * that compares the row orders it against its own readings
 * (`orderRowReadings`), since a joined `get` may have been issued before
 * them. No read is added.
 */
export function inspectPersonaUpgrade(
  key: string,
  persona: Persona | undefined = configuredPersonaForDelivery(key),
  withinOwnLaunch = false,
  onRow?: (row: GetResult, span: RowReadSpan) => void,
): Promise<TagUpgradeInspection> {
  const running = tagUpgradeReads.get(key)
  if (running) {
    if (onRow === undefined) return running
    // a joining caller relies on the same inspection, so it is told the same row.
    const holder = tagUpgradeRows.get(running)
    return running.then((inspection) => {
      tellTagUpgradeRow(holder, onRow)
      return inspection
    })
  }
  const holder: TagUpgradeReading = {}
  const promise = (async (): Promise<TagUpgradeInspection> => {
    if (personaLatchedNow(key) || heldGateReadingOf(key) !== undefined || isKnownUnapplied(key)) return 'unreadable'
    if ((!withinOwnLaunch && isLaunchInFlight(key)) || isLiveRowSequenceRunning(key)) return 'deferred'
    const issued = nextRowReadOrder()
    const read = await readPersonaOwnRow(key, { site: 'tag upgrade', what: 'fresh get' })
    const returned = nextRowReadOrder()
    if (read.kind !== OWN_ROW_READ_ROW || read.latched) return 'unreadable'
    holder.row = read.row
    holder.span = { issued, returned }
    tellTagUpgradeRow(holder, onRow)
    if (!noteTagPromptReading(key, read.row)) return 'current'
    if (AGENT_DIRECTOR_DEAD_STATES.has(read.row.state)) return 'current'
    if (persona === undefined || !['waiting', 'pending', 'ask_user'].includes(read.row.state)) return 'deferred'
    const configDir = checkLaunchConfigDir(persona)
    if (!configDir.ok) { deferLaunchForConfigDir(persona, configDir); return 'deferred' }
    const comparison = compareRowToPersona(read.row, persona, spawnHomeDir())
    if (comparison.cwdCheckDeferred) return 'deferred'
    if (isKnownUnapplied(key) || personaLatchedNow(key) || heldGateReadingOf(key) !== undefined ||
        (deliveryLifecycle && (!deliveryLifecycle.active(key) || deliveryLifecycle.owner(key) !== 'free'))) return 'deferred'
    const { startAnswer } = startRecoverySequence({ persona, ref: personaRef(persona) }, latchRowStateRead(read.row.state), false, false, true)
    return startAnswer === LIVE_ROW_START_STARTED || startAnswer === LIVE_ROW_START_ALREADY_RUNNING ? 'replacing' : 'deferred'
  })()
  tagUpgradeRows.set(promise, holder)
  tagUpgradeReads.set(key, promise)
  void promise.finally(() => { if (tagUpgradeReads.get(key) === promise) tagUpgradeReads.delete(key) }).catch(() => {})
  return promise
}

// fail closed before every actual launch, including a reuse and resume: the
// preparer writes the Launch Call's Persona Prompt File and the Shared Prompt
// File (from the applied top-level prompt keys) and returns its warning
// lines, which `launchCallWithWindow` logs at the call's two recorded ends.
// Its `stateDir` (the production preparer's) is the one directory spawns name
// the Persona Prompt File under (`promptStateDir`).
export type SystemPromptPreparer = ((persona: Persona, context?: LaunchPromptContext) => LaunchPromptPreparation) & { readonly stateDir?: string }
let systemPromptPreparer: SystemPromptPreparer | undefined
export function setSystemPromptPreparer(prepare: SystemPromptPreparer | undefined): void {
  systemPromptPreparer = prepare
}
/** The installed preparer's state directory; with none installed, or one without it, `resolveServerStateDir()`. */
function promptStateDir(): string {
  return systemPromptPreparer?.stateDir ?? resolveServerStateDir()
}
class SystemPromptPreparationError extends Error {}
function promptFailureResult(key: string, err: unknown): SpawnPersonaResult | undefined {
  if (err instanceof PersonaEligibilityChanged) return { key, action: 'deferred' }
  if (err instanceof LaunchConfigDirPreparationError) {
    deferLaunchForConfigDir(err.persona, err.failure)
    return deferredResult(err.persona, err.failure)
  }
  if (!(err instanceof SystemPromptPreparationError)) return undefined
  return { key, action: SPAWN_ACTION_RETRYING }
}

// ---------------------------------------------------------------------------
// Launch through the common preparation and call-window path.
function launchPrepared<T>(
  persona: Persona,
  _ref: string,
  verb: 'spawn' | 'resume',
  call: (client: Client) => Promise<T>,
  runningAgent: RunningAgent,
): Promise<T> {
  return launchCallWithWindow(persona, verb, call, runningAgent)
}

// ---------------------------------------------------------------------------
// Each launch call's window
// ---------------------------------------------------------------------------

/** A launch call's window ended because the call returned success. */
export const LAUNCH_CALL_END_RETURNED = 'returned'
/** A launch call's window ended because the call ended in a launch timeout (`isLaunchTimeoutError`). */
export const LAUNCH_CALL_END_LAUNCH_TIMEOUT = 'launch-timeout'

/** How a launch call's window ended. */
export type LaunchCallEnd = typeof LAUNCH_CALL_END_RETURNED | typeof LAUNCH_CALL_END_LAUNCH_TIMEOUT

/**
 * The window of a persona's latest launch call: the verb the
 * call declared (`spawn`, plain or reuse, or `resume`), its start, and, once
 * it returned success or ended in a launch timeout, its end and how it ended.
 * A call that ended any other way keeps no end.
 */
export interface LaunchCallWindowRecord extends LaunchCallWindow {
  readonly verb: 'spawn' | 'resume'
  readonly end?: LaunchCallEnd
}

/**
 * Each persona's latest launch call's window, kept beside the
 * launch-in-flight state (`inFlightLaunches`). Replaced at each launch call
 * for the persona; forgotten at its teardown's kill (`forgetLaunchCalls`)
 * and by `_resetInFlightLaunches`.
 */
const launchCallWindows = new Map<string, LaunchCallWindowRecord>()

/**
 * The window of persona `key`'s latest launch call, or
 * `undefined` when none is kept. Its times are wall-clock epoch
 * milliseconds on the session manager's clock (`_setNow`). Read-only.
 */
export function launchCallWindowOf(key: string): LaunchCallWindowRecord | undefined {
  return launchCallWindows.get(key)
}

/**
 * Forget persona `key`'s launch-call window, its "this launch's row"
 * record, its record of a launch whose
 * `send-keys` answered `ErrSpawnNotInteractive`, its record of CSCB's own
 * launch, and its resumed launch's record and its run of
 * resumes that ended before reporting in, as its teardown does
 * (`killPersonaInstanceForTeardown`, which runs once the persona's launch in
 * flight has settled). Silent; never throws.
 */
export function forgetLaunchCalls(key: string): void {
  forgetRunningAgent(key)
  launchCallWindows.delete(key)
  thisLaunchRows.delete(key)
  notInteractiveLaunches.delete(key)
  ownLaunches.delete(key)
  // the teardown's kill ends any resumed launch, which is not a
  // failed one, and a persona brought up again starts a fresh run.
  unreportedResumes.delete(key)
  resumesEndedUnreported.delete(key)
}


const notInteractiveLaunches = new Map<string, number>()


export function recordSendKeysNotInteractive(key: string, launchStart: unknown): void {
  const launchStartMs = launchStartInstantOf(launchStart)
  if (launchStartMs === undefined) return
  notInteractiveLaunches.set(key, launchStartMs)
}

/**
 * Whether persona `key`'s launch with the launch start `launchStart`, raw
 * or parsed, met a `send-keys` that answered `ErrSpawnNotInteractive`
 * true only when the persona's record
 * names that instant (`launchStartInstantOf`, so both launch-start forms of
 * one instant match); false for any other launch start, for one that is
 * absent or does not parse, and when no record is kept. Read-only; never
 * throws.
 */
export function launchMetSendKeysNotInteractive(key: string, launchStart: unknown): boolean {
  const recorded = notInteractiveLaunches.get(key)
  if (recorded === undefined) return false
  return launchStartInstantOf(launchStart) === recorded
}

// ---------------------------------------------------------------------------
// CSCB's own launch
// ---------------------------------------------------------------------------


export interface OwnLaunchRecord {
  readonly launchStartMs: number
  readonly window: LaunchCallWindowRecord
}


const ownLaunches = new Map<string, OwnLaunchRecord>()

/** Persona `key`'s record of CSCB's own launch, or `undefined` when none is kept. Read-only. */
export function ownLaunchRecordOf(key: string): OwnLaunchRecord | undefined {
  return ownLaunches.get(key)
}


function recordOwnLaunch(
  key: string,
  window: LaunchCallWindowRecord | undefined,
  end: LaunchCallEnd,
  launchStartedAt: unknown,
): boolean {
  try {
    if (window === undefined || window.end !== end || launchCallWindows.get(key) !== window) return false
    const launchStartMs = parseLaunchStart(launchStartedAt)
    if (launchStartMs === undefined || !isLaunchStartInWindow(launchStartedAt, window)) return false
    ownLaunches.set(key, { launchStartMs, window })
    return true
  } catch {
    return false
  }
}

/** Record a successful launch from AD's own pending row, before pending-row recovery decides ownership. */
function recordReturnedOwnLaunchOnRead(key: string, row: GetResult, window: LaunchCallWindowRecord | undefined): void {
  if (row.instance_id !== personaInstanceId(key) || row.state !== AGENT_DIRECTOR_PENDING_STATE) return
  // Keep the window captured before the read: a later launch or teardown
  // must prevent this read from restoring the earlier launch's record.
  recordOwnLaunch(key, window, LAUNCH_CALL_END_RETURNED, row.launch_started_at)
}

/**
 * Whether persona `key`'s row's current launch, whose raw launch start as
 * read now is `launchStart` (raw or parsed), is CSCB's own:
 * true only when the persona's own-launch record is kept, that launch start
 * equals the recorded one (`launchStartInstantOf`, so both launch-start forms
 * of one instant match), and no `send-keys` on the row answered
 * `ErrSpawnNotInteractive` during that launch
 * (`launchMetSendKeysNotInteractive`). False for a launch start that is
 * absent or does not parse. Whether it is a relaunch an abort made earlier in
 * the same stuck-launch episode is the pending-row rule's per-episode abort
 * state, not this query's. Read only from the rule's step 3, on a row decided
 * covered. Read-only; never throws.
 */
export function isCscbOwnLaunch(key: string, launchStart: unknown): boolean {
  try {
    const record = ownLaunches.get(key)
    if (record === undefined) return false
    if (launchStartInstantOf(launchStart) !== record.launchStartMs) return false
    return !launchMetSendKeysNotInteractive(key, launchStart)
  } catch {
    return false
  }
}

/** Compare only AD provenance; no observation counter or local life identity. */
function runningAgentRowOrder(row: RunningAgentRowObservation, before: RunningAgentRowObservation): number | undefined {
  const created = parseLaunchStart(row.started_at), beforeCreated = parseLaunchStart(before.started_at)
  const launched = parseLaunchStart(row.launch_started_at), beforeLaunched = parseLaunchStart(before.launch_started_at)
  if (created !== undefined && beforeCreated !== undefined && created !== beforeCreated) return created - beforeCreated
  if (launched !== undefined && beforeLaunched !== undefined && launched !== beforeLaunched) return launched - beforeLaunched
  if (row.session_id === before.session_id && created === beforeCreated && launched === beforeLaunched) return 0
  return undefined
}

function runningAgentRowFollows(row: RunningAgentRowObservation, before: RunningAgentRowObservation | undefined, callStartMs: number): boolean {
  if (before && row.instance_id !== before.instance_id) return false
  // The cache may predate intervening resumes. Newer than that cache is not
  // enough: replacement evidence must be strictly after this call's boundary.
  // Equality at the clocks' millisecond resolution cannot order a row.
  const observedStart = parseLaunchStart(row.launch_started_at) ?? parseLaunchStart(row.started_at)
  if (observedStart === undefined || observedStart <= callStartMs) return false
  const order = before && runningAgentRowOrder(row, before)
  return order === undefined || order > 0
}

/**
 * One launch call of `persona` (`client.spawn`, plain or reuse, or
 * `client.resume`, declared as `verb`), made with that `Persona`, the one its
 * caller built the call's parameters from: its key, working directory,
 * prompt preparation and reactions come from it, and nothing here looks the
 * persona up again by key, so a change confirmed during the call cannot mix
 * two versions of the persona. First the installed prompt preparer runs with
 * `persona`; when it throws, the failure is reported and the call is not made
 * (`SystemPromptPreparationError`). The call goes through spawn detection
 * (`withSpawnDetection`), recording its window: a new window
 * starts just before the call, on the session manager's clock (`_now`),
 * replacing the persona's earlier one, and the call forgets the persona's
 * "this launch's row" record (`thisLaunchRows`) and its record of CSCB's own
 * launch (`ownLaunches`), putting both back when it answers
 * `ErrInstanceIdCollision`, which started no launch
 * (`restoreLaunchRecords`); the window's end is taken
 * when the call returns success or, for a launch timeout
 * (`isLaunchTimeoutError`: `ErrCallTimeout`, or `ErrTmuxUnresponsive` whose
 * description carries "the session may have been created"), when the call's
 * error reaches CSCB. Any other error leaves the window with no end. At
 * exactly those two ends the preparation's warning lines are always logged,
 * each once (a line describes the file this call prepared), and the
 * persona's Reactions In Force record is replaced with `persona`'s Effective
 * reactions (`recordReactionsInForce`) only while the call's window is still
 * the persona's latest (no later launch call, and no teardown's
 * `forgetLaunchCalls`, came after it). A prompt-preparation failure,
 * `ErrInstanceIdCollision`, CONFLICT and every other error log no line and
 * leave the record as it was, so a ladder logs each line once, from the
 * call that launched. A forced-launch seam's observer set for the persona is told how the
 * call settled (`tellForcedLaunchObserver`; none is set outside those seams).
 * The call's answer or error is passed on unchanged. Every launch call goes
 * through here: every plain spawn (`plainSpawnOutcomeAt`) and a reuse spawn
 * directly, and every `resume` through `launchPrepared`.
 */
async function launchCallWithWindow<T>(
  persona: Persona,
  verb: 'spawn' | 'resume',
  call: (client: Client, preparation: LaunchPromptPreparation, folder?: ConfigDirCheckResult) => Promise<T>,
  resumeAgent?: RunningAgent,
): Promise<T> {
  const { key } = persona
  if (!isSupportedPersona(persona) || !personaEligibleNow(key)) throw new PersonaEligibilityChanged()
  let promptWarnings: LaunchPromptPreparation = []
  try {
    promptWarnings = systemPromptPreparer?.(persona, { verb }) ?? []
    if (verb === 'spawn' && agentProfileFor(persona.agent).prepareLaunchPromptText && promptWarnings.personaPromptText === undefined) {
      throw new Error('Launch requires prepared persona prompt text')
    }
  } catch (err) {
    reportSystemPromptFailureAtSite(key, err)
    throw new SystemPromptPreparationError('system-prompt-unwritable')
  }
  // Recheck after preparation, before a window or AD budget is consumed.
  const folder = verb === 'spawn' ? checkLaunchConfigDir(persona) : undefined
  if (folder && !folder.ok) throw new LaunchConfigDirPreparationError(persona, folder)
  const logPromptWarnings = (): void => {
    for (const line of promptWarnings) console.error(line)
  }
  deliveryLifecycle?.activate(key)
  const keptThisLaunchRow = thisLaunchRows.get(key)
  const keptOwnLaunch = ownLaunches.get(key)
  thisLaunchRows.delete(key)
  ownLaunches.delete(key)
  const started: LaunchCallWindowRecord = { verb, startMs: _now() }
  const launchedAgent = verb === 'spawn' ? persona.agent : resumeAgent
  launchCallWindows.set(key, started)
  invalidateRunningAgentReads(key)
  let observedDuringCall: RunningAgentRowObservation | undefined
  let unorderableAgentEvidence = false
  const stopObserving = watchRunningAgentRows(key, (row, predecessor) => {
    if (!runningAgentRowFollows(row, predecessor, started.startMs)) {
      // Equal-time provenance cannot distinguish an unseen predecessor from
      // a replacement. Retain uncertainty when its identity conflicts.
      const observedStart = parseLaunchStart(row.launch_started_at) ?? parseLaunchStart(row.started_at)
      if (observedStart === started.startMs &&
        (!predecessor || runningAgentRowOrder(row, predecessor) !== 0) &&
        (launchedAgent === undefined || compareRowAgent(row.agent, launchedAgent).kind !== ROW_AGENT_MATCH)) {
        unorderableAgentEvidence = true
      }
      return
    }
    // A repeated reading of the replacement can refine its Agent (including
    // unknown); an older launch cannot displace newer evidence already seen.
    if (!observedDuringCall || (runningAgentRowOrder(row, observedDuringCall) ?? 0) >= 0) observedDuringCall = row
  })
  const mayPublish = () => launchCallWindows.get(key) === started &&
    (!deliveryLifecycle || deliveryLifecycle.active(key)) && personaEligibleNow(key)
  const publishRunningAgent = (agent: RunningAgent): void => {
    if (!mayPublish()) return
    if (observedDuringCall) {
      invalidateRunningAgentReads(key)
      observeRunningAgentRow(key, observedDuringCall)
    } else recordRunningAgentLaunch(key, unorderableAgentEvidence ? undefined : agent)
  }
  let result: T
  try {
    result = await withSpawnDetection(key, persona.working_directory, verb, client => call(client, promptWarnings, folder))
  } catch (err) {
    if (observedDuringCall || !isAdErrorInstance(err, ErrInstanceIdCollision)) publishRunningAgent(undefined)
    tellForcedLaunchObserver(key, { threw: true, error: err })
    if (isLaunchTimeoutError(err, verb)) {
      logPromptWarnings()
      endLaunchCallRecorded(persona, started, LAUNCH_CALL_END_LAUNCH_TIMEOUT)
    }
    if (isAdErrorInstance(err, ErrInstanceIdCollision)) restoreLaunchRecords(key, started, keptThisLaunchRow, keptOwnLaunch)
    throw err
  } finally {
    stopObserving()
  }
  if (!personaEligibleNow(key)) throw new PersonaEligibilityChanged()
  if (launchCallWindows.get(key) === started) invalidateRunningAgentReads(key)
  publishRunningAgent(launchedAgent)
  tellForcedLaunchObserver(key, { threw: false })
  logPromptWarnings()
  endLaunchCallRecorded(persona, started, LAUNCH_CALL_END_RETURNED)
  return result
}

/**
 * End `started`, `persona`'s launch call's window, with `end` and replace the
 * persona's Reactions In Force record from `persona`, both only while
 * `started` is still the persona's latest window.
 */
function endLaunchCallRecorded(persona: Persona, started: LaunchCallWindowRecord, end: LaunchCallEnd): void {
  if (launchCallWindows.get(persona.key) !== started) return
  endLaunchCallWindow(persona.key, started, end)
  recordReactionsInForce(persona)
}

/**
 * After persona `key`'s launch call whose window is `started` answered
 * `ErrInstanceIdCollision` (by class), which created no row and started no
 * launch, put back the "this launch's row" record
 * and the record of CSCB's own launch the call set
 * aside at its start, so an earlier launch's records survive a call that
 * changed nothing. Each record is put back only while `started` is still the
 * persona's latest window (no later launch call, and no teardown's
 * `forgetLaunchCalls`, came after it) and nothing set that record during the
 * call. Every other outcome, a CONFLICT refusal included (CSCB cannot tell
 * agent-director's pre-spawn scan refusal, which writes no row, from one
 * after "duplicate session", which may leave this call's row `pending`), may
 * have started a launch, and the records stay forgotten. Either record still
 * counts only for the launch start it carries (`isCscbOwnLaunch`,
 * `checkThisLaunchRowOnRead`). Silent; never throws.
 */
function restoreLaunchRecords(
  key: string,
  started: LaunchCallWindowRecord,
  thisLaunchRow: ThisLaunchRowRecord | undefined,
  ownLaunch: OwnLaunchRecord | undefined,
): void {
  try {
    if (launchCallWindows.get(key) !== started) return
    if (thisLaunchRow !== undefined && !thisLaunchRows.has(key)) thisLaunchRows.set(key, thisLaunchRow)
    if (ownLaunch !== undefined && !ownLaunches.has(key)) ownLaunches.set(key, ownLaunch)
  } catch {
    /* a record not put back only fails safe: no abort, the held text */
  }
}

/**
 * "This launch's row" (rule 3): after a launch call
 * of persona P ended in a launch timeout, the one `get` that followed it read
 * P's row `pending` with a launch start inside that call's window. The
 * record keeps that launch start (epoch ms, as `parseLaunchStart` reads it)
 * and the window.
 */
export interface ThisLaunchRowRecord {
  readonly launchStartMs: number
  readonly window: LaunchCallWindowRecord
}

/**
 * Each persona's "this launch's row" record (`ThisLaunchRowRecord`), set by
 * the step after a launch's UNAVAILABLE outcome (`afterLaunchUnavailable`)
 * and checked at every shared own-row read (`checkThisLaunchRowOnRead`).
 * Forgotten at a new launch call for the persona (`launchCallWithWindow`; put
 * back after a call that answered `ErrInstanceIdCollision`,
 * `restoreLaunchRecords`), by rule 3's check, at its teardown's kill
 * (`forgetLaunchCalls`) and by
 * `_resetInFlightLaunches`.
 */
const thisLaunchRows = new Map<string, ThisLaunchRowRecord>()

/** Persona `key`'s "this launch's row" record, or `undefined` when none is kept. Read-only. */
export function thisLaunchRowOf(key: string): ThisLaunchRowRecord | undefined {
  return thisLaunchRows.get(key)
}

/** `checkThisLaunchRowOnRead`'s reading for a read that found no row (`ErrSpawnNotFound`). */
const THIS_LAUNCH_ROW_READ_ABSENT = 'absent'

/** What one own-row read found, for `checkThisLaunchRowOnRead`: the row's state and its raw launch start, or no row. */
type ThisLaunchRowReading = { readonly state: string; readonly launchStartedAt: unknown } | typeof THIS_LAUNCH_ROW_READ_ABSENT

/**
 * The line of the contract third end rule, at the read
 * `at` that found persona `ref`'s row, this launch's, in the live state
 * `state` (through `isSafeIdentifier`), with whether the condition was asked
 * to end:
 *
 * [slack] <site>: <what> for <ref>: this launch's row left pending for <state> after its launch timeout — the tmux-unresponsive condition ends if it holds (rule 3)
 * [slack] <site>: <what> for <ref>: this launch's row left pending for <state> after its launch timeout — no condition sink is installed, so nothing ends (rule 3)
 */
export function thisLaunchRowLiveLine(at: OwnRowReadSite, ref: string, state: string, asked: boolean): string {
  const ended = asked ? 'the tmux-unresponsive condition ends if it holds' : 'no condition sink is installed, so nothing ends'
  return `[slack] ${at.site}: ${at.what} for ${ref}: this launch's row left pending for ${isSafeIdentifier(state) ? state : 'unknown'} after its launch timeout — ${ended} (rule 3)`
}


function checkThisLaunchRowOnRead(key: string, reading: ThisLaunchRowReading, latched: boolean, at: OwnRowReadSite): void {
  try {
    const record = thisLaunchRows.get(key)
    if (record === undefined) return
    if (reading === THIS_LAUNCH_ROW_READ_ABSENT) {
      thisLaunchRows.delete(key)
      return
    }
    const { state } = reading
    if (state === AGENT_DIRECTOR_PENDING_STATE) {
      if (parseLaunchStart(reading.launchStartedAt) !== record.launchStartMs) thisLaunchRows.delete(key)
      return
    }
    if (AGENT_DIRECTOR_DEAD_STATES.has(state)) {
      thisLaunchRows.delete(key)
      return
    }
    if (!AGENT_DIRECTOR_LIVE_STATES.has(state)) return
    thisLaunchRows.delete(key)
    if (latched) return
    const asked = endTmuxUnresponsiveForLaunchRow(key, state)
    console.error(thisLaunchRowLiveLine(at, at.ref ?? keyRef(key), state, asked))
  } catch {
    /* the rule never changes what the read answers */
  }
}

/** End `started`, persona `key`'s window, now, with `end`, while it is still the persona's latest. */
function endLaunchCallWindow(key: string, started: LaunchCallWindowRecord, end: LaunchCallEnd): void {
  if (launchCallWindows.get(key) !== started) return
  launchCallWindows.set(key, { ...started, endMs: _now(), end })
}


const inFlightLaunches = new Map<string, Promise<SpawnPersonaResult>>()


export function _resetInFlightLaunches(): void {
  _resetRunningAgents()
  inFlightLaunches.clear()
  tagUpgradeCandidates.clear()
  tagUpgradeReads.clear()
  cancelledLaunchWaits.clear()
  launchCallWindows.clear()
  thisLaunchRows.clear()
  notInteractiveLaunches.clear()
  ownLaunches.clear()
  unreportedResumes.clear()
  resumesEndedUnreported.clear()
  for (const wait of workingRowWaits.values()) {
    wait.cancelled = true
    wait.wake()
  }
  workingRowWaits.clear()
}


export function isLaunchInFlight(key: string): boolean {
  return inFlightLaunches.has(key)
}

/** The launches whose success runs the after-launch step, as the `pre_trust` line names them. */
export type LaunchVerb = typeof LAUNCH_VERB_SPAWN | typeof LAUNCH_VERB_RESUME | typeof LAUNCH_VERB_REUSE_SPAWN
/** A plain spawn (a first or retry spawn, or the spawn after `resume` found no row). */
export const LAUNCH_VERB_SPAWN = 'spawn'
/** A `resume`. */
export const LAUNCH_VERB_RESUME = 'resume'
/** A reuse spawn: agent-director's `spawn` with the reuse flag (`reuseSpawnForPersona`). */
export const LAUNCH_VERB_REUSE_SPAWN = 'reuse spawn'

/** The head of every `pre_trust` line. */
export const PRE_TRUST_LOG_PREFIX = '[slack] spawnForPersona: '


export function preTrustLogLine(ref: string, verb: LaunchVerb, preTrust: PreTrust | undefined): string {
  if (preTrust === undefined) {
    return (
      `${PRE_TRUST_LOG_PREFIX}${ref} ${verb} result carries no pre_trust: ` +
      `it came from an agent-director older than Phase 1 (logged only)`
    )
  }
  return `${PRE_TRUST_LOG_PREFIX}${ref} ${verb} pre_trust=${renderPreTrustValue(preTrust)} (logged only)`
}

/**
 * A present `pre_trust` value as the log shows it: a string through
 * `renderLogMessageText`, any other JSON value by its JSON text, rendered the
 * same way; `<unreadable>` when that renders to nothing. Never throws.
 */
function renderPreTrustValue(value: unknown): string {
  let text: string
  try {
    text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '')
  } catch {
    text = ''
  }
  const rendered = renderLogMessageText(text)
  return rendered === '' ? '<unreadable>' : rendered
}


function afterLaunchSucceeded(
  key: string,
  ref: string,
  verb: LaunchVerb,
  launched: SpawnResult | ResumeResult,
): void {
  noteLaunchForResumeCount(key, verb)
  console.error(preTrustLogLine(ref, verb, launched?.pre_trust))
  armPendingRowWatch(key, ref)
}


export async function whenLaunchSettled(key: string): Promise<void> {
  const inFlight = inFlightLaunches.get(key)
  if (inFlight === undefined) return
  try {
    await inFlight
  } catch {
    /* the launch's own caller handles its outcome */
  }
}


export async function spawnForPersona(
  persona: Persona,
  config: PersonaConfig,
  isStartup = true,
  hooks?: LaunchHooks,
  deadEvidence?: CarriedDeadEvidence,
): Promise<SpawnPersonaResult> {
  const { key } = persona
  if (!isSupportedPersona(persona) || !personaEligibleNow(key)) return { key, action: 'deferred' }
  const ref = personaRef(persona)
  // a persona held on ErrInvalidFlags is not launched, whoever
  // asks, and joins no launch in flight: no agent-director call, no trust
  // patch, no record. A latched persona still gets the
  // latched gate's answer.
  const held = heldResult(key, ref, 'spawnForPersona')
  if (held !== undefined) return held
  // while P's live-row sequence runs (its own step-6 launch in
  // flight included), no other launch for P starts or joins one: no
  // agent-director call, no record.
  // A latched persona still gets the latched gate's answer.
  const sequenceWaiting = sequenceWaitingResult(key, ref, 'spawnForPersona')
  if (sequenceWaiting !== undefined) return sequenceWaiting
  // while an old life may still run in P's working
  // directory, P is not brought up: no agent-director call, no trust patch,
  // no record. P is recorded as waiting, the hold's wait
  // is started and P's retry timer armed. A hold on P's own row is not this
  // gate's (retired-key rule). A latched persona still gets the
  // latched gate's answer.
  const oldLifeHeld = oldLifeHoldResult(persona, ref, 'spawnForPersona')
  if (oldLifeHeld !== undefined) return oldLifeHeld
  // decided again from its cause or verdict, so a value cast
  // past the brand carries only what its source proves.
  const carriedIn = carriedDeadEvidenceOf(deadEvidence?.source)
  const inFlight = inFlightLaunches.get(key)
  if (inFlight) {
    console.error(`[slack] spawnForPersona: launch already in flight for ${ref} — joining it`)
    if (carriedIn.source !== DEAD_EVIDENCE_NONE) console.error(joinedLaunchDropsDeadEvidenceLine(ref, carriedIn))
    return inFlight
  }

  // a latched persona is not launched, whoever asks (the start
  // pass, the bring-up controller, an apply's bring-up, a restart, a retry):
  // no config-dir hold and no
  // agent-director call. A latch that cannot be read counts as latched.
  const latched = latchGateReadingOf(key)
  if (latched !== undefined) {
    console.error(latchedLaunchSkipLine('[slack] spawnForPersona:', ref, latched.latchCase, latched.failure))
    return { key, action: 'latched' }
  }

  const configDir = checkLaunchConfigDir(persona)
  if (!configDir.ok) {
    deferLaunchForConfigDir(persona, configDir)
    return deferredResult(persona, configDir)
  }

  if (isDryRun()) {
    console.error(`[slack] dry-run: skipping spawn for ${ref} cwd=${persona.working_directory}`)
    return { key, action: 'no-op' }
  }

  endPromptRowDeferral(key)
  // the ladder is a launch attempt; joiners get its result, `retrying` included.
  const launch = runInAttempt(key, 'launch', async (attempt) =>
    retryingWhenArmed(await runPersonaLadder(persona, config, isStartup, ref, hooks, carriedIn), attempt),
  )
  inFlightLaunches.set(key, launch)
  try {
    return await launch
  } finally {
    if (inFlightLaunches.get(key) === launch) {
      inFlightLaunches.delete(key)
      // a teardown's cancel of this launch's wait ends with it, and
      cancelledLaunchWaits.delete(key)
    }
  }
}

/**
 * `spawnForPersona`'s line when a call that carried an escalate-dead verdict
 * (`carried`) joins persona `ref`'s launch already in flight:
 * it gets that launch's result, and its verdict is dropped.
 */
export function joinedLaunchDropsDeadEvidenceLine(ref: string, carried: CarriedDeadEvidence): string {
  return `[slack] spawnForPersona: the joining call for ${ref} carried an escalate-dead verdict (${describeDeadEvidence(carried)}) — dropped; it gets the launch in flight's result`
}

/**
 * `retrying` in place of `result` when it is `failed`, not
 * marked `stopping`, and the launch attempt's last agent-director error
 * armed the persona's retry timer, which now owns the
 * persona. Any other result is returned as it is.
 */
function retryingWhenArmed(result: SpawnPersonaResult, attempt: AttemptView): SpawnPersonaResult {
  if (result.action !== 'failed' || result.stopping === true || attempt.lastError?.armed !== true) return result
  return { key: result.key, action: SPAWN_ACTION_RETRYING }
}

/** What the ladder answered for a `transient` reconnect (`transientReconnectResult`). */
export type TransientReconnectAnswer = 'latched' | typeof SPAWN_ACTION_RETRYING | typeof SPAWN_ACTION_RECONNECT_DISABLED | 'stopping'

/**
 * The ladder's one line for a `transient` reconnect at its `waiting` or
 * `working` branch (`state`), with what it answered.
 */
export function transientReconnectLine(ref: string, state: string, answer: TransientReconnectAnswer): string {
  const what =
    answer === 'latched'
      ? 'the persona is latched — answering latched'
      : answer === 'stopping'
        ? 'a version re-check decided that the server stops — answering failed, marked stopping'
        : answer === SPAWN_ACTION_RECONNECT_DISABLED
          ? 'answering reconnect-disabled; automatic retries for this reconnect attempt are disabled'
          : 'answering retrying; the per-persona deferred-reconnect timer owns its retry'
  return `[slack] spawnForPersona: the reconnect for ${ref} (state=${state}) was transient: nothing was typed; ${what}; no spawn-failure notice, no spawn-failed entry, nothing counted`
}

/**
 * The ladder's result for a `transient` reconnect at its `waiting` or
 * `working` branch: a `failed` result marked
 * `stopping` when a version re-check decided the stop;
 * `latched` when the reconnect latched the persona or found it latched, or
 * the latched query (`personaLatchedNow`) answers it latched;
 * `reconnect-disabled` when this reconnect's automatic retry was retired;
 * otherwise `retrying` (which `launchSession` answers as
 * `'refused'` and the restart path never counts). No spawn-failure notice,
 * no `spawn-failed` entry, nothing counted,
 * and nothing more is called. One line (`transientReconnectLine`).
 */
function transientReconnectResult(
  key: string,
  ref: string,
  state: string,
  transient: { latched?: true; stopping?: true; retryDisabled?: true },
): SpawnPersonaResult {
  // Recovery can discover uncertain queued input before the reconnect itself
  // runs. Its old transient line's "nothing was typed" claim is then false.
  const held = heldInputAnswer(key)
  if (transient.stopping) {
    if (!held) console.error(transientReconnectLine(ref, state, 'stopping'))
    return { key, action: 'failed', stopping: true }
  }
  if (transient.latched || personaLatchedNow(key)) {
    if (!held) console.error(transientReconnectLine(ref, state, 'latched'))
    return { key, action: 'latched' }
  }
  if (transient.retryDisabled) {
    if (!held) console.error(transientReconnectLine(ref, state, SPAWN_ACTION_RECONNECT_DISABLED))
    return { key, action: SPAWN_ACTION_RECONNECT_DISABLED }
  }
  if (!held) console.error(transientReconnectLine(ref, state, SPAWN_ACTION_RETRYING))
  return { key, action: SPAWN_ACTION_RETRYING }
}

/** A caller's view into the collision ladder one `spawnForPersona` call starts. */
export interface LaunchHooks {
  /**
   * Called once, as the ladder starts waiting for a `working` row to settle
   * (`waitForWaitingAndReconnect`, up to `WAIT_FOR_WAITING_TIMEOUT_MS`). The
   * start pass stops waiting for the launch here and lets it finish in the
   * background; the launch stays in flight until it settles. Must not throw.
   */
  onWorkingRowWait?: () => void
}

/**
 * One collision ladder for a persona; `spawnForPersona` single-flights it per
 * key. `carriedDeadEvidence` is the escalate-dead verdict the restart path
 * carried in, kept for the run (`LadderRun`).
 * Not `async` on purpose (keeps callers' microtask timing); its async-arrow caller turns a throw into a rejection.
 */
function runPersonaLadder(
  persona: Persona,
  config: PersonaConfig,
  isStartup: boolean,
  ref: string,
  hooks: LaunchHooks | undefined,
  carriedDeadEvidence: CarriedDeadEvidence,
): Promise<SpawnPersonaResult> {
  const { key } = persona

  // while the key is recorded its first launch is a
  // reuse spawn, never a plain spawn and never a `resume`; this launch
  // decision also writes again a mark held only in memory. Its reading and
  // the key's record generation are the attempt's start, which every reuse
  // the ladder makes compares against.
  const retired = retiredLaunchReadingOf(key)
  const run: LadderRun = {
    persona,
    config,
    isStartup,
    ref,
    hooks,
    reuseCollisionRerun: false,
    plainSpawnCollisionRerun: false,
    carriedDeadEvidence,
    retiredAtStart: retiredKeyAttemptStartOf(key, retired),
  }
  if (retired.recorded) return retiredKeyFirstLaunch(run, retired)

  // Attempt fresh spawn ---
  // the first spawn is plain (`buildSpawnParams`, no reuse
  // flag), so a key whose row is already there collides and goes on to the
  // collision `get` and `resume` below, which keep the conversation. Only the
  // reuse launch adds the flag; the only first launch that is a reuse is a
  // retired key's (above).
  // table through the one plain-spawn outcome
  // handler. A CONFLICT latches the persona with the refused operation
  // "plain spawn": the pre-spawn scan's refusal wrote no row, and one after
  // "duplicate session" ended the new row unless agent-director's end write
  // was not applied; nothing of the row was read before this first spawn,
  // so the latch-time `status` read gives its state. An
  // `ErrTmuxSessionCreate` (by class) is one counted launch failure: nothing
  // is killed and no spawn is made in its place, and the persona's retry
  // timer is armed at once in pending-only mode. Its `pending` row is never
  // CSCB's own launch, so the retries wait it out through the pending-row
  // rule, never killing it, and bring the persona up once it reads
  // `missing`. Its collision
  // leads on to get-then-act, as its first run, not a re-run, and never to
  // the spawn-failure notice.
  return plainSpawnOutcomeAt<SpawnPersonaResult>({
    persona,
    isStartup,
    ref,
    config,
    what: 'spawn',
    lastRead: NOTHING_READ,
    spawnedLine: (r) => `[slack] spawnForPersona: spawned ${ref} instanceId=${r.instance_id}`,
    collided: () => {
      console.error(`[slack] spawnForPersona: ErrInstanceIdCollision for ${ref} — fetching current state`)
      return ladderGetThenAct(run)
    },
  })
}

/** What the ladder's lines call its retry spawn after the collision `get` answered `ErrSpawnNotFound`. */
const LADDER_RETRY_SPAWN_WHAT = 'retry-spawn'

/** What the retired-key rule's lines call the reuse spawn it makes. */
const RETIRED_KEY_REUSE_WHAT = "retired key's reuse spawn"

/** The replace step's reason for a retired key's row. */
const RETIRED_KEY_WHY = 'its key is retired'

/** A retired key's reading in words, for a line: whether its new life has begun. */
function describeRetiredMark(retired: RetiredKeyReading): string {
  return retired.marked ? 'its new life has begun' : 'no new life has begun yet, so any row it has is the old life'
}

/**
 * The first launch of persona `run.persona` while its key is recorded
 * (`retired`, the launch decision's reading): one line, then
 * one reuse spawn of `cscb_<key>` (`reuseSpawnForPersona`) whatever
 * row there is, marked or not: never a plain spawn and never a `resume`. With
 * no row it is an ordinary fresh spawn, which makes agent-director's
 * pre-spawn scan (HO rev 15); on a finished row it resets the row to a new
 * life. Nothing of the row was read before it, so a CONFLICT or UNUSABLE
 * NAME takes the one latch-time `status` read. Its success answers
 * `fresh-retired` and sets the mark; every other outcome but a
 * collision is. A collision (the row is live, `pending` included)
 * goes on to get-then-act (`ladderGetThenAct`), whose collision `get` reads the row
 * and whose retired-key rule decides on it: an old life goes through the
 * live-row sequence, so each live old life costs one refused reuse. That
 * collision is the attempt's one reuse collision, so this
 * get-then-act is marked as its one re-run (`run.reuseCollisionRerun`): a
 * reuse there that collides too re-runs nothing, arms the retry timer and
 * answers `retrying` (`reuseFinishedRow`). That get-then-act carries no
 * escalate-dead verdict: a verdict handed in is void
 * (`voidDeadEvidence`, `DEAD_EVIDENCE_VOIDED_BY_RETIRED_KEY_FIRST_LAUNCH`),
 * since the launch starts a new life the verdict never saw, and a live row is
 * judged afresh at the next attempt. Never throws.
 */
async function retiredKeyFirstLaunch(run: LadderRun, retired: RetiredKeyReading): Promise<SpawnPersonaResult> {
  const { persona, config, isStartup, ref } = run
  console.error(
    `[slack] spawnForPersona: ${ref}'s key is retired (${describeRetiredMark(retired)}) — its first launch is a reuse spawn of the same id, never a plain spawn or a resume`,
  )
  const reused = await reuseSpawnForPersona(persona, config, {
    isStartup,
    lastRead: NOTHING_READ,
    firstLaunch: true,
    retiredAtStart: run.retiredAtStart,
  })
  if (!isReuseSpawnCollided(reused)) return reused
  // this collision is the attempt's one reuse collision, so
  // get-then-act runs as its one re-run, and a reuse collision there is the
  // second one (`reuseFinishedRow`).
  console.error(
    `[slack] spawnForPersona: the ${RETIRED_KEY_REUSE_WHAT} of ${ref} collided — fetching current state; this is the one get-then-act a reuse collision gives`,
  )
  // the get-then-act carries no verdict; the new life this
  // launch starts is not the one the verdict saw.
  const voided = voidDeadEvidence(run, CARRIED_DEAD_EVIDENCE_NONE, DEAD_EVIDENCE_VOIDED_BY_RETIRED_KEY_FIRST_LAUNCH)
  return ladderGetThenAct({ ...voided.run, reuseCollisionRerun: true })
}

/**
 * The retired-key rule at the collision ladder's get-then-act, for persona `run.persona` whose key the installed store has
 * recorded (`retired`), deciding on `lastRead`, the state the collision
 * `get` read (no row for `ErrSpawnNotFound`), with no further read:
 *   - finished (`ended`, `missing` or no row), marked or not: the replace
 *     step's finished-row branch, one reuse spawn of the same id, whose
 *     collision re-runs get-then-act once (`replacePersonaRow`,
 * `reuseFinishedRow`);
 *   - live (every other state, `pending` and a state CSCB does not know
 *     included) with no mark: the row is the old life, and the replace step's
 *     live branch starts the live-row sequence with the retired-key flag, the
 *     conversation not kept and alert context `recovery`, seeded with the
 *     state read; no other launch call is made, and the answer is
 *     `sequence-waiting` (`held` for a persona held on `ErrInvalidFlags`);
 *   - live with the mark set: undefined, so the ladder's own live branches
 *     handle the row as any live row of the persona (the reconnect, the
 *     `working` wait, the prompt-row read, the `pending` step); it is never
 *     replaced by this rule. A path there that reaches `resumeOrFreshSpawn`
 *     makes a reuse instead of a `resume`.
 * Never throws.
 */
function retiredKeyAtCollision(
  run: LadderRun,
  retired: RetiredKeyReading,
  lastRead: LatchRowState,
  rowAgent?: RowAgentKind,
): Promise<SpawnPersonaResult> | undefined {
  if (retired.marked && !lastReadIsFinished(lastRead)) return undefined
  // `rowAgent`: the collision row's Agent reading, for the reuse's success line only.
  return replacePersonaRow(run, lastRead, `${RETIRED_KEY_WHY} and ${describeRetiredMark(retired)}`, true, rowAgent)
}

/**
 * The collision ladder's get-then-act: the
 * collision `get`, then the `cwd` guard and the state branches, as
 * `spawnForPersona`'s step 5 lists them. Entered once after the first
 * spawn's collision, and once more when a reuse spawn of the replace step's
 * finished-row branch collides (`run.reuseCollisionRerun`, `reuseFinishedRow`).
 * A retired key's first launch is itself a reuse, so its collision enters it
 * as that one re-run (`retiredKeyFirstLaunch`). Never throws.
 */
async function ladderGetThenAct(run: LadderRun): Promise<SpawnPersonaResult> {
  const { persona, config, isStartup, ref, hooks } = run
  const { key } = persona
  const life = deliveryLifecycle, request = life?.coveredReconnect(key), reconnectRun = life?.coveredReconnectRun(key)
  const ownership = { life, request, run: reconnectRun }
  // Collision-handling: get-then-act ---
  // the collision `get` is the shared own-row read. A read
  // that latched the persona (its own row reading `pending` with no launch
  // start, whatever its `cwd`, or a `provenance_conflict`
  // note on it) ends the ladder here, before the `cwd` and `config_dir` guards and the
  // state branches: no wait, sweep, reconnect, sequence or launch, no
  // notice, nothing counted.
  // the collision `get`'s span, so a later reading is used only when proven newer.
  const collisionIssued = nextRowReadOrder()
  const collisionRead = await readPersonaOwnRow(key, { ...COLLISION_GET_SITE, ref })
  const collisionSpan: RowReadSpan = { issued: collisionIssued, returned: nextRowReadOrder() }
  if (collisionRead.kind === OWN_ROW_READ_SKIPPED) return { key, action: 'deferred' }
  // an UNUSABLE NAME answer latched the persona: no
  // retry spawn, sequence or launch, no notice, nothing counted.
  if (collisionRead.kind === OWN_ROW_READ_LATCHED) return { key, action: 'latched' }
  // the get is awaited, and the persona may have latched
  // elsewhere meanwhile (the health tick's liveness read): no retry
  // spawn, wait, resume, sequence or launch follows.
  if (latchedAfterOwnRowRead(key, 'spawnForPersona', 'collision get', ref)) return { key, action: 'latched' }
  if (collisionRead.kind !== OWN_ROW_READ_ROW) {
    if (collisionRead.kind === OWN_ROW_READ_ABSENT) {
      // the collision `get` read the row gone, which voids any
      // verdict the restart path carried in for the rest of the attempt: the
      // retry spawn's collision re-run, and the retired key's reuse, carry none.
      run = voidDeadEvidence(run, CARRIED_DEAD_EVIDENCE_NONE, deadEvidenceVoidingRead(DEAD_EVIDENCE_READ_BY_COLLISION_GET, LATCH_ROW_STATE_NO_ROW)).run
      // a retired key gets no plain spawn: the row is gone,
      // so its reuse spawn is an ordinary fresh spawn.
      const retired = retiredKeyReadingOf(key)
      const retiredStep = retired.recorded ? retiredKeyAtCollision(run, retired, LATCH_ROW_STATE_NO_ROW) : undefined
      if (retiredStep !== undefined) return retiredStep
      // Race: row deleted between spawn-collision and get. Retry spawn once,
      // through the one plain-spawn outcome handler; the
      // collision `get` read no row, and a collision of this spawn
      // re-runs get-then-act once (`plainSpawnCollisionAtLadder`).
      console.error(`[slack] spawnForPersona: ErrSpawnNotFound after collision for ${ref} — retrying spawn (single retry)`)
      return plainSpawnOutcomeAt<SpawnPersonaResult>({
        persona,
        isStartup,
        ref,
        config,
        what: LADDER_RETRY_SPAWN_WHAT,
        lastRead: LATCH_ROW_STATE_NO_ROW,
        spawnedLine: (r) => `[slack] spawnForPersona: retry-spawn succeeded for ${ref} instanceId=${r.instance_id}`,
        collided: () => plainSpawnCollisionAtLadder(run, LADDER_RETRY_SPAWN_WHAT),
      })
    }
    // a read error is a refusal,
    // an ENVIRONMENT, a CONFIG and an UNCLASSIFIED answer
    // (`ErrSystemInstallDisappeared` too) included.
    const err = collisionRead.error
    const refused = refusalAt(key, err, 'get', 'spawnForPersona', 'collision get', ref)
    if (refused) return refused
    // Not reached: every `get` error but ErrSpawnNotFound and UNUSABLE NAME
    // is a refusal. Any other ends the ladder 'failed': no spawn-failure
    // notice, no `spawn-failed` entry.
    console.error(`[slack] spawnForPersona: collision get failed for ${ref}: ${describeAgentDirectorFailure(err)} — nothing more is called`)
    return { key, action: 'failed' }
  }
  if (collisionRead.latched) return { key, action: 'latched' }
  const { row } = collisionRead
  // the collision `get`'s reading with its span: what a later reading is ordered against.
  const held: HeldReading = { reading: { row, span: collisionSpan } }

  const { state } = row
  console.error(`[slack] spawnForPersona: collision resolved, state=${state} for ${ref}`)
  // the collision `get` is the path's last read until a later
  // read replaces it (the working-row wait's, the prompt row's re-read).
  const lastRead = latchRowStateRead(state)
  // dead evidence covers one life. A collision `get` that
  // reads the row `ended` or `missing` voids the verdict the restart path
  // carried in, for every branch below and any re-run of get-then-act.
  const carriedIn = run.carriedDeadEvidence
  const collisionVoidedBy = lastReadIsFinished(lastRead) ? deadEvidenceVoidingRead(DEAD_EVIDENCE_READ_BY_COLLISION_GET, lastRead) : undefined
  if (collisionVoidedBy !== undefined) run = voidDeadEvidence(run, CARRIED_DEAD_EVIDENCE_NONE, collisionVoidedBy).run

  // a row in another directory (by
  // real path) is never resumed, reconnected or waited on, whatever its state
  // and resume_enabled: it is replaced with no row deleted, a live row
  // through the live-row sequence, then a reuse spawn; a finished row by a
  // reuse spawn (the replace step).
  const comparison = compareRowToPersona(row, persona, spawnHomeDir())
  noteTagPromptReading(key, row)
  if (!comparison.tagPrompt && (AGENT_DIRECTOR_DEAD_STATES.has(state) || ['waiting', 'pending', 'ask_user'].includes(state))) {
    return replacePersonaRow(run, lastRead, TAG_UPGRADE_WHY, undefined, comparison.agentComparison.kind)
  }
  if (!comparison.tagPrompt) {
    // working/check_permission wait for a fresh eligible read.
    hooks?.onWorkingRowWait?.()
    const waited = await waitForWaitingAndReconnectWithCause(key, config, ref, undefined, ownership)
    if (waited.outcome === 'dead-session') return ladderGetThenAct(run)
    if (waited.outcome === 'profile-skipped') return { key, action: SPAWN_ACTION_PROFILE_SKIPPED }
    if (waited.outcome === WAIT_OUTCOME_LATCHED) return { key, action: 'latched' }
    if (waited.stopping) return { key, action: 'failed', stopping: true }
    return { key, action: isLiveRowSequenceRunning(key) ? 'sequence-waiting' : SPAWN_ACTION_RETRYING }
  }
  const cwdStep = cwdGuardAt(run, row, comparison, () => replacePersonaRow(run, lastRead, CWD_MISMATCH_WHY, undefined, comparison.agentComparison.kind))
  if (cwdStep !== undefined) return cwdStep

  // while the key is recorded the collision `get` decides by
  // the retired-key rule (read after it, since that read may have cleared
  // the entry of a marked key): a finished row gets the reuse, an
  // old life the live-row sequence; a new life (mark set) that is live
  // goes on to the live branches below as any live row.
  const retired = retiredKeyReadingOf(key)
  const retiredStep = retired.recorded ? retiredKeyAtCollision(run, retired, lastRead, comparison.agentComparison.kind) : undefined
  if (retiredStep !== undefined) return retiredStep

  if (state === 'ended' || state === 'missing') {
    // an escalate-dead verdict the restart path carried in is
    // named in one line, which says that this read voided it (above); with
    // none carried the path holds none. Either way the path holds no dead
    // evidence from here on.
    if (carriedIn.source !== DEAD_EVIDENCE_NONE) {
      console.error(deadSessionRouteLine(ref, state, CARRIED_DEAD_EVIDENCE_NONE, carriedIn, collisionVoidedBy))
    }
    return resumeOrFreshSpawn(run, held, {
      lastRead,
      lastReadBy: DEAD_EVIDENCE_READ_BY_COLLISION_GET,
      deadEvidence: run.carriedDeadEvidence,
    })
  }

  if (state === 'waiting' || state === 'working') {
    const profile = agentProfileForRow(row.agent)
    if (!profile || profile.recoversOwnMcpSession) {
      if (ownsMcpReconnect(deliveryLifecycle, key, ownership)) retireProfileSkippedReconnect(life, key, request, reconnectRun)
      return { key, action: SPAWN_ACTION_PROFILE_SKIPPED }
    }
    if (!ownsMcpReconnect(deliveryLifecycle, key, ownership)) return { key, action: 'deferred' }
  }

  if (state === 'waiting') {
    // one `send-keys`, never retried, with the collision
    // `get`'s `waiting` as its last read. A 'dead-session' answer, whatever
    // its cause (a GONE `send-keys`, a refusal as not interactive, or no
    // row), takes the find-missing run and then resume/fresh-spawn, whose
    // resume or spawn decides what holds the persona's name.
    // The route hands on its own cause: only `tmux-gone` is dead evidence;
    // `row-not-interactive` and `row-absent` are never taken as proof that
    // the worker is gone. A 'transient' answer types
    // nothing and counts nothing.
    const result = await reconnectMcpWithCause(key, lastRead, ref, { isStartup, ownership })
    if (result.outcome === 'profile-skipped') return { key, action: SPAWN_ACTION_PROFILE_SKIPPED }
    // the reconnect's own Full Row, when it read one, replaces the collision row whole.
    if (result.outcome === 'dead-session') return deadSessionRoute(run, evidenceAfter(held, result), state, result.deadCause, result.finishedState, lastRead)
    if (result.outcome === 'input-unconfirmed') return { key, action: SPAWN_ACTION_RETRYING }
    if (result.outcome === 'transient') return transientReconnectResult(key, ref, state, result)
    return { key, action: 'reconnected' }
  }

  if (state === 'working') {
    // the same mapping as the `waiting` branch.
    // waitForWaitingAndReconnect returns 'ok' once it typed `/mcp reconnect`;
    // 'not-reconnected' on live transient transitions, whenever the
    // row reads live at the deadline (a long turn isn't an error), and when
    // the timeout `status` read fails; 'dead-session' when
    // the row reads ended or missing (or the timeout sweep + status verdict
    // says so; cause `row-read-finished`), when its reconnect
    // answered 'dead-session' (the reconnect's cause), or when the row is
    // absent (`ErrSpawnNotFound`; cause `row-absent`): the
    // recovery's resume or spawn then decides what holds the name, and the
    // route hands on the wait's cause, of which only the reconnect's
    // `tmux-gone` is dead evidence; 'transient' when its
    // reconnect was 'transient' or its findMissing sweep was refused:
    // nothing typed, nothing counted.
    // the wait can take up to WAIT_FOR_WAITING_TIMEOUT_MS; tell the
    // caller (the start pass lets the launch go on in the background).
    hooks?.onWorkingRowWait?.()
    // the collision row and its span: the wait carries a later row only when proven newer.
    const waited = await waitForWaitingAndReconnectWithCause(key, config, ref, held, ownership)
    const { outcome } = waited
    if (outcome === 'profile-skipped') return { key, action: SPAWN_ACTION_PROFILE_SKIPPED }
    // the persona latched during the wait (a CONFLICT
    // or UNUSABLE NAME at a read, a note its transcript `get` read, or a
    // latch set elsewhere): nothing more for it.
    if (outcome === WAIT_OUTCOME_LATCHED) return { key, action: 'latched' }
    if (waited.outcome === 'dead-session') {
      // Full Rows the wait held overlapped and differ, or one read live cannot
      // be ordered against the finished state it ended on, so none may decide:
      // the existing `deferred` answer, uncounted, nothing armed and no line,
      // no resume or replacement; a later ordinary reading decides.
      if (waited.rowsUnordered === true) return { key, action: 'deferred' }
      // the wait's newest Full Row, when one of its reads returned one,
      // replaces the collision row whole; its bound (`readsReturnedBy`) travels with it.
      return deadSessionRoute(run, evidenceAfter(held, waited), state, waited.deadCause, waited.finishedState, waited.lastRead ?? lastRead)
    }
    // the evidence read's version re-check decided the stop:
    // no post, no `spawn-failed` entry, nothing counted (as at a resume).
    if (waited.stopping) return { key, action: 'failed', stopping: true }
    // report the real outcome, not `reconnected`. A wait its persona's
    // teardown cancelled typed nothing either, and its session is left to
    // the teardown.
    if (outcome === 'not-reconnected' || outcome === 'cancelled') return { key, action: 'not-reconnected' }
    // a 'transient' wait (its reconnect's, or a refused
    // findMissing sweep's) types nothing and counts nothing. A `status`
    // error in the wait never gets here.
    if (outcome === 'input-unconfirmed') return { key, action: SPAWN_ACTION_RETRYING }
    if (outcome === 'transient') return transientReconnectResult(key, ref, state, waited)
    return { key, action: 'reconnected' }
  }

  if (PROMPT_ROW_STATES.has(state)) {
    // never typed into, but its session may be gone.
    return launchOnPromptRow(run, held, state)
  }

  if (state === 'pending') {
    // a configured persona's own `pending` row with no launch
    // start never reaches here: the collision `get` latched it first.
    // the ladder's `pending` step: a row that is not
    // covered goes through the live-row sequence; a covered row is left,
    // its retry timer armed in pending-only mode, and, at a retry of the
    // persona's timer only, gets the pending-row rule's one run of that
    // retry; from any other origin it is only armed.
    return ladderPendingRowStep(run, row, lastRead)
  }

  console.error(`[slack] spawnForPersona: unexpected state=${state} for ${ref} — no action`)
  return { key, action: 'no-op' }
}

// ---------------------------------------------------------------------------
// The reuse spawn
// ---------------------------------------------------------------------------

/** The prefix of the reuse spawn's own lines. */
const REUSE_SPAWN_SITE = 'reuseSpawnForPersona'

/**
 * The read name a reuse spawn's success gives the end line of the old-life
 * hold it ends for the key's new life.
 */
export const OLD_LIFE_NEW_LIFE_READ = `${REUSE_SPAWN_SITE}: reuse spawn succeeded`

/** What the reuse spawn's lines call the call. */
const REUSE_SPAWN_WHAT = 'reuse spawn'

/**
 * The reuse spawn's answer to `ErrInstanceIdCollision`: the
 * row is live (a launch in progress included), so nothing was launched. Not
 * a launch result: no notice, no entry, nothing counted and nothing armed by
 * the reuse itself. Its caller decides what follows: the live-row sequence
 * ends without its launch and arms the collision cause; a collision
 * ladder reuse site re-runs get-then-act once, and a second collision arms
 * that cause and ends the attempt (`reuseFinishedRow`).
 */
export const REUSE_SPAWN_COLLIDED = 'reuse-collided'

/** The reuse spawn's collided answer (`REUSE_SPAWN_COLLIDED`). */
export interface ReuseSpawnCollided {
  readonly key: string
  readonly action: typeof REUSE_SPAWN_COLLIDED
}

/**
 * What the reuse spawn answers: a launch result, or the collided answer.
 * The collided answer's action is none of `SpawnPersonaResult`'s, so a
 * caller must tell it apart (`isReuseSpawnCollided`) before it can pass the
 * answer on as a launch result: no caller can count a collision by mistake.
 */
export type ReuseSpawnResult = SpawnPersonaResult | ReuseSpawnCollided

/** Whether a reuse spawn's answer is its collided answer. */
export function isReuseSpawnCollided(result: ReuseSpawnResult): result is ReuseSpawnCollided {
  return result.action === REUSE_SPAWN_COLLIDED
}

/** What the reuse spawn is told by its caller. */
export interface ReuseSpawnOptions {
  /** Whether the launch is part of the start pass (a `spawn-failed` entry is written only then). */
  readonly isStartup: boolean
  /**
   * The row state the caller last read before the reuse (`LATCH_ROW_STATE_NO_ROW`
   * included): the state a CONFLICT or UNUSABLE NAME latch records. Never re-read here. Undefined only for a launch that read
   * nothing of the row: a retired key's first launch, the forced
   * reuse spawn (`_forceReuseSpawnForPersona`) and the reuse after the forced
   * `resume`'s no-transcript answer. A CONFLICT or UNUSABLE NAME there takes
   * the one latch-time `status` read, as the plain first spawn's does.
   */
  readonly lastRead: LatchRowState | undefined
  /**
   * Identifies a retired key's first launch for callers.
   */
  readonly firstLaunch?: boolean
  /**
   * Set only by the forced-launch seams: the forced reuse spawn's
   * (`_forceReuseSpawnForPersona`), and the forced `resume`'s
   * (`_forceResumeForPersona`) through the no-transcript step
   * (`NoTranscriptReuseOptions.forcedWhat`). What their lines call the forced
   * launch. A success with nothing read names it as the reason nothing was
   * read, in place of a retired key's first launch.
   */
  readonly forcedWhat?: string
  /**
   * The installed retired-key store's reading of the key and its record
   * generation when the launch attempt this reuse runs in started: the collision ladder's (`LadderRun.retiredAtStart`) or the
   * live-row sequence's (its request's). A success sets the "new life has
   * begun" mark only when the key was recorded then and no recording has
   * named it since (`reuseSuccessAction`). Absent, for a reuse with no
   * attempt context: read just before the call.
   */
  readonly retiredAtStart?: RetiredKeyAttemptStart
  /**
   * What the reading that decided this reuse showed of the row's Agent
   * against the persona's (`compareRowAgent`), for the success line's
   * history clause only, never a decision: `match` keeps the same-Agent
   * wording; `different` (an Agent Switch, whose reuse starts a new life)
   * and `unreadable` take `REUSE_SWITCH_HISTORY_CLAUSE`. Absent: no reading
   * of the row's Agent was given, which is never taken as a match and takes
   * `REUSE_SWITCH_HISTORY_CLAUSE` too. Every caller that read the row
   * passes its reading.
   */
  readonly rowAgent?: RowAgentKind
}

/**
 * The reuse success line's history clause for a proven Agent Switch, a row
 * whose Agent could not be read, and a reuse that read nothing of the row,
 * in place of a claim that its earlier life was kept.
 */
export const REUSE_SWITCH_HISTORY_CLAUSE =
  'earlier history and records stay inspectable; an Agent switch starts a new life and never resumes the earlier conversation, even after switching back'

/**
 * The reuse success line's account of the row's earlier history, from what
 * the caller read before it (`options`), with no read of its own: no row, an
 * ordinary fresh spawn; nothing read, `REUSE_SWITCH_HISTORY_CLAUSE` after
 * what was read; a reading that showed the row's Agent matching, the
 * same-Agent wording, naming `persona`'s Agent by its profile's registry
 * name with its first letter capitalized (`Claude`, `Codex`); any other
 * (a different or unreadable Agent, or no reading of it given),
 * `REUSE_SWITCH_HISTORY_CLAUSE`: an omitted reading is never taken as a
 * match. Pure.
 */
function reuseHistoryClause(options: ReuseSpawnOptions, persona: Persona): string {
  if (options.lastRead === LATCH_ROW_STATE_NO_ROW) return 'the id had no row when last read (an ordinary fresh spawn), so no prior sessions are kept'
  if (options.lastRead === NOTHING_READ) {
    const what = options.forcedWhat !== undefined ? `the ${options.forcedWhat}, made through its test seam` : "a retired key's first launch"
    return `nothing of its row was read before it (${what}); ${REUSE_SWITCH_HISTORY_CLAUSE}`
  }
  if (options.rowAgent !== ROW_AGENT_MATCH) return REUSE_SWITCH_HISTORY_CLAUSE
  const name = agentProfileFor(persona.agent).agent
  return `its ${name.charAt(0).toUpperCase()}${name.slice(1)} row retains its AD life and prior sessions`
}

/**
 * The line a successful reuse spawn logs once, beside its launch and
 * pre-trust lines, when agent-director's result names the original
 * arguments it removed for an Agent Switch (`SpawnResult.dropped_args`,
 * nonempty): the tokens in their order as a JSON array, through the shared
 * redacting, single-line, capped renderer. A record for the operator only,
 * never an input to any decision. Pure:
 *
 * [slack] reuseSpawnForPersona: <ref> switching reuse dropped_args=<safe-json-array> — the switch starts fresh and resumes nothing
 */
export function switchDroppedArgsLine(ref: string, args: readonly string[]): string {
  return `[slack] ${REUSE_SPAWN_SITE}: ${ref} switching reuse dropped_args=${renderLogMessageText(JSON.stringify(args))} — the switch starts fresh and resumes nothing`
}

/** The `dropped_args` a successful launch's result names, when it names one or more; undefined otherwise. Pure; never throws. */
function droppedArgsOf(launched: SpawnResult): readonly string[] | undefined {
  const dropped: unknown = launched?.dropped_args
  return Array.isArray(dropped) && dropped.length > 0 ? dropped.map((token: unknown) => String(token)) : undefined
}


export async function reuseSpawnForPersona(
  persona: Persona,
  config: PersonaConfig,
  options: ReuseSpawnOptions,
): Promise<ReuseSpawnResult> {
  const { key } = persona
  if (!isSupportedPersona(persona) || !personaEligibleNow(key)) return { key, action: 'deferred' }
  const ref = personaRef(persona)
  const configDir = checkLaunchConfigDir(persona)
  if (!configDir.ok) {
    deferLaunchForConfigDir(persona, configDir)
    return deferredResult(persona, configDir)
  }
  let launched: SpawnResult
  // the reading and record generation the launch attempt
  // started under (read now when the caller gave none); a key recorded since
  // gets no mark at the reuse's success (`reuseSuccessAction`).
  const retiredAtStart = options.retiredAtStart ?? retiredKeyAttemptStartOf(key)
  try {
    launched = await launchCallWithWindow(persona, 'spawn', (client, preparation, folder) =>
      spawnPreparedPersona(client, persona, config, preparation, folder, true))
  } catch (err) {
    const promptFailure = promptFailureResult(key, err)
    if (promptFailure) return promptFailure
    // a latch re-check's retry whose answer is definite clears
    // the latch before the answer's class handling.
    if (isDefiniteLaunchAnswer(err, 'spawn')) clearLatchBeforeOutcome(key)
    return reuseSpawnFailedAt(persona, err, options.isStartup, ref, options.lastRead, retiredAtStart)
  }
  // a latch re-check's retry that was not refused clears the
  clearLatchBeforeOutcome(key)
  // a reuse of an id with no row is an ordinary fresh spawn; no prior sessions are kept.
  console.error(
    `[slack] ${REUSE_SPAWN_SITE}: reuse-spawned ${ref} instanceId=${personaInstanceId(key)} — a fresh conversation on its own id; ${reuseHistoryClause(options, persona)}`,
  )
  // agent-director's own report of a switch's removed arguments, logged once; never read for any decision.
  const dropped = droppedArgsOf(launched)
  if (dropped !== undefined) console.error(switchDroppedArgsLine(ref, dropped))
  // for a retired key the new life has begun; its mark is set.
  const action = reuseSuccessAction(key, ref, retiredAtStart)
  afterLaunchSucceeded(key, ref, LAUNCH_VERB_REUSE_SPAWN, launched)
  return { key, action }
}

/**
 * outcome table for a value the reuse spawn's call threw, classified by class (`src/ad-error-class.ts`),
 * with the refused operation "reuse spawn" and `lastRead` as the recorded
 * row state of a latch (nothing read, at a retired key's first launch: the
 * one latch-time `status` read):
 *   - `ErrInstanceIdCollision`: one line and the collided answer
 *     (`REUSE_SPAWN_COLLIDED`): no notice, no entry, nothing counted; it
 *     never reaches `notifySpawnFailure`;
 * - `ErrInvalidFlags`: one immediate version re-check, and the
 * hold decision on its answer (`decideInvalidFlagsHold`): a stop
 *     answers `failed` marked `stopping`, with no post, nothing counted and no
 * hold (the server stops); a pass, a could-not-run or a
 *     not-running answer holds the persona through the installed hold, under
 *     the pass's version or the re-check's last version seen
 *     (`lastAdVersionSeen`), and answers `held`: no spawn-failure notice, no
 *     `spawn-failed` entry, nothing counted, nothing reported to the
 *     unclassified-error episode and nothing armed. Never another launch, a
 *     delete or a tmux-touching call;
 *   - a CONFLICT or an UNUSABLE NAME for a persona latched elsewhere during
 * the call (`latchedElsewhereDuringCall`): `latched`,
 *     nothing set; a call inside a latch re-check skips this check;
 *   - CONFLICT (`conflictAt`): the persona latches with the case its
 *     description gives ("another agent-director store" and "conflicting
 *     labels" included) and `lastRead` ("no row" for a reuse of an id with
 *     no row, which the pre-spawn scan refused, writing no row); `latched`;
 *   - UNUSABLE NAME (`unusableNameAt`): latched with the refused operation
 *     none; `latched`;
 *   - UNAVAILABLE (every form, a launch timeout included), ENVIRONMENT,
 *     CONFIG and UNCLASSIFIED (`refusalAt`): one line and `failed`, which the
 *     launch answers as `retrying` when the attempt's last error armed the
 *     retry timer (`retryingWhenArmed`): never counted, no notice; the
 *     reporting point has armed the retry timer, started the condition or
 *     raised the outage, and fed the unclassified-error episode, by class.
 *     An UNAVAILABLE one is then followed by one `get` and its decision, with
 * no launch in the attempt (`afterLaunchUnavailable`): a
 *     reuse of a recorded key that timed out but launched, whose `get` reads
 *     this launch's row, sets the key's mark and ends its old-life hold
 * there, and still answers `retrying`;
 *   - LAUNCH FAILURE (`ErrTmuxSessionCreate`): one counted launch failure
 *     (one line, the spawn-failure notice, a `spawn-failed` entry at start,
 * `failed`), never a kill and never a spawn in its place; the
 *     persona's retry timer is also armed at once in pending-only mode
 * (`armPendingOnlyAfterLaunchFailure`; HO rev 28),
 *     whatever row the reuse was made over, and the result says so
 *     (`pendingOnlyArmed`); the result is marked `countedClass`;
 *   - DIRECTORY (`ErrCwdNotFound`, `ErrCwdNotADirectory`): `failed`, counted
 *     (marked `countedClass`), the wrapper having raised `cwd-unreachable`;
 *   - any other value (a GONE name, a STATE name the reuse gives no meaning):
 * UNCLASSIFIED row.
 * Never throws.
 */
async function reuseSpawnFailedAt(
  persona: Persona,
  err: unknown,
  isStartup: boolean,
  ref: string,
  lastRead: LastRowRead,
  retiredAtStart: RetiredKeyAttemptStart,
): Promise<ReuseSpawnResult> {
  const { key } = persona
  if (isAdErrorInstance(err, ErrInstanceIdCollision)) {
    console.error(
      `[slack] ${REUSE_SPAWN_SITE}: ${describeAgentDirectorFailure(err)} on the ${REUSE_SPAWN_WHAT} of ${ref} — its row is live, so nothing was launched; no spawn-failure notice, nothing counted`,
    )
    return { key, action: REUSE_SPAWN_COLLIDED }
  }
  if (isInvalidFlagsError(err)) return invalidFlagsAtReuse(key, err, ref)
  if (latchedElsewhereDuringCall(key, err, REUSE_SPAWN_SITE, REUSE_SPAWN_WHAT, ref)) return { key, action: 'latched' }
  const latched =
    (await conflictAt(key, err, REFUSED_OPERATION_REUSE_SPAWN, lastRead, REUSE_SPAWN_WHAT, ref, REUSE_SPAWN_SITE)) ??
    (await unusableNameAt(key, err, lastRead, REUSE_SPAWN_SITE, REUSE_SPAWN_WHAT, ref))
  if (latched) return latched
  const refused = refusalAt(key, err, 'spawn', REUSE_SPAWN_SITE, REUSE_SPAWN_WHAT, ref)
  // an UNAVAILABLE outcome (a launch timeout, HO rev
  // 20's holder included) is followed by one `get`, and no launch, in this
  // attempt; a reuse that timed out but launched sets the key's mark there.
  if (refused) {
    return isUnavailableRefusal(refused, err)
      ? afterLaunchUnavailable(
          { persona, isStartup, ref, verb: 'spawn', what: REUSE_SPAWN_WHAT, reuseRetiredAtStart: retiredAtStart },
          err,
          refused,
        )
      : refused
  }
  const { errorClass } = classifyAdError(err)
  // The class is decided by the classifier above; the `instanceof` check only narrows
  // the type for the describer and the notice.
  if (errorClass === AD_ERROR_CLASS_LAUNCH_FAILURE && err instanceof AgentDirectorError) {
    const described = describeAgentDirectorFailure(err)
    console.error(
      `[slack] ${REUSE_SPAWN_SITE}: ${REUSE_SPAWN_WHAT} failed for ${ref}: ${described} — a counted launch failure; nothing is killed and no spawn is made in its place`,
    )
    if (isStartup) recordStartupError(STARTUP_ERROR_SPAWN_FAILED, `${REUSE_SPAWN_WHAT} failed for ${ref}: ${described}`)
    notifySpawnFailure(key, err, isStartup)
    // (HO rev 28): the row may read restored,
    // live, gone or still `pending`; the retry's read decides.
    return launchFailureResult(key)
  }
  // `cwd-unreachable` was raised by the spawn's wrapper; counted.
  if (errorClass === AD_ERROR_CLASS_DIRECTORY) return { key, action: 'failed', countedClass: true }
  // a name the reuse gives no meaning.
  const classification = unclassifiedClassificationOf(err)
  reportUnclassifiedAtSite(key, err, 'spawn', classification)
  logRefusal(REUSE_SPAWN_SITE, REUSE_SPAWN_WHAT, ref, describeAdErrorClassification(classification))
  return { key, action: 'failed' }
}

/**
 * The reuse spawn's `ErrInvalidFlags` row:
 * exactly one immediate version re-check through the `ErrInvalidFlags` step
 * (`classifyWithInvalidFlagsRecheck`), then the hold decision on its answer
 * (`decideInvalidFlagsHold`, with the re-check's last version seen,
 * `lastAdVersionSeen`):
 *   - stop: one line and `failed` marked `stopping`; nothing posted, nothing
 * counted and no hold, since the server stops;
 *   - hold (a pass, a could-not-run or a not-running answer): persona `key`
 *     is held through the installed hold (`setInvalidFlagsHold`) under the
 *     decision's version, whose set reaction in `main()` stops its retry
 * timer and posts alert once in its episode; one line
 *     (`reuseInvalidFlagsHeldLine`), and `held`. With no hold installed the
 *     answer is the same and the line says nothing is held.
 * Either way no other launch of any kind, no delete and no tmux-touching
 * call follows; nothing is reported to the unclassified-error episode and
 * nothing is armed. Never throws.
 */
async function invalidFlagsAtReuse(key: string, err: InvalidFlagsError, ref: string): Promise<SpawnPersonaResult> {
  const step = await classifyWithInvalidFlagsRecheck(err)
  const decision = decideInvalidFlagsHold(step.recheck, lastAdVersionSeen())
  if (decision.kind === INVALID_FLAGS_HOLD_DECISION_STOP) {
    // The stop posts nothing to Slack, and a launch it ends is not counted.
    console.error(
      `[slack] ${REUSE_SPAWN_SITE}: ${REUSE_SPAWN_WHAT} failed for ${ref}: ${describeAdErrorClassification(step.classification)} (after one immediate agent-director version re-check: ${step.recheck.kind}); no other launch`,
    )
    return { key, action: 'failed', stopping: true }
  }
  let held: string
  const hold = invalidFlagsHold
  if (hold === undefined) {
    held = 'no ErrInvalidFlags hold is installed, so nothing is held'
  } else {
    try {
      hold.set(key, decision.version)
      held = `the persona is held under agent-director version ${describeHoldVersion(decision.version)}`
    } catch (thrown) {
      held = `holding the persona failed: ${describeThrownValue(thrown)}`
    }
  }
  console.error(reuseInvalidFlagsHeldLine(ref, describeAgentDirectorFailure(err), step.recheck.kind, held))
  return { key, action: 'held' }
}

/**
 * The reuse spawn's line for an `ErrInvalidFlags` whose immediate version
 * re-check answered `recheck` (a pass, could not run or not running), with
 * `held`, what holding the persona did.
 * `described` is `describeAgentDirectorFailure` of the error.
 */
export function reuseInvalidFlagsHeldLine(ref: string, described: string, recheck: string, held: string): string {
  return `[slack] ${REUSE_SPAWN_SITE}: ${REUSE_SPAWN_WHAT} of ${ref} answered ${described} (after one immediate agent-director version re-check: ${recheck}) — ${held}; answering held: no other launch, no delete, no spawn-failure notice, nothing counted`
}

// ---------------------------------------------------------------------------
// The live-row sequence registry
// ---------------------------------------------------------------------------

/** The start entry's answer when no registry is installed: nothing was started. */
export const LIVE_ROW_START_NOT_INSTALLED = 'not-installed'

/** The start entry's answer for a persona held on `ErrInvalidFlags`: nothing was started. */
export const LIVE_ROW_START_HELD = 'held'

/** What the session manager's start entry answers: the registry's answer, that none is installed, or that the persona is held. */
export type LiveRowSequenceStartEntryAnswer =
  | LiveRowSequenceStartAnswer
  | typeof LIVE_ROW_START_NOT_INSTALLED
  | typeof LIVE_ROW_START_HELD

/**
 * The installed live-row sequence registry (`createLiveRowSequenceRegistry`,
 * one per server; production: built in `main()` before the start pass). With
 * none installed (unit tests that install none) no sequence runs: the start
 * entry answers `not-installed` with one line, the running query answers
 * false and a stop does nothing.
 */
let liveRowSequenceRegistry: LiveRowSequenceRegistry | undefined

/** Removes the sequence-stop set observer from the installed latch; undefined while none is registered. */
let removeSequenceLatchObserver: (() => void) | undefined

/**
 * Install the server's live-row sequence registry, or remove it with
 * undefined. Start sites (the collision ladder's replace
 * step) reach it through the start entry here
 * (`startLiveRowSequence`). When a latch with `addSetObserver` is
 * installed too, one set observer stops a latched persona's running sequence
 * (`stopSequenceOnLatch`), whichever of the two is installed second.
 */
export function setLiveRowSequenceRegistry(registry: LiveRowSequenceRegistry | undefined): void {
  liveRowSequenceRegistry = registry
  syncSequenceLatchObserver()
}

/** The site the start entry's held line names. */
const LIVE_ROW_SEQUENCE_START_SITE = 'startLiveRowSequence'

/** Test-only seam: remove the installed registry and its latch observer (the registry's sequences are not stopped). */
export function _resetLiveRowSequenceRegistry(): void {
  setLiveRowSequenceRegistry(undefined)
}

/**
 * Register the sequence-stop set observer on the installed latch exactly
 * once while both a registry and a latch with `addSetObserver` are
 * installed; remove it otherwise. Called by both installers.
 */
function syncSequenceLatchObserver(): void {
  removeSequenceLatchObserver?.()
  removeSequenceLatchObserver = undefined
  const latch = conflictLatch
  if (liveRowSequenceRegistry !== undefined && latch?.addSetObserver !== undefined) {
    removeSequenceLatchObserver = latch.addSetObserver(stopSequenceOnLatch)
  }
}

/**
 * The latch's set observer for the live-row sequence: stops persona `event.key`'s running sequence with the reason
 * `latched`. The stop signal is set synchronously, inside this call, so the
 * sequence makes no call after the one in progress returns. Does nothing
 * when none runs for the persona. Returns nothing to await; never throws.
 */
function stopSequenceOnLatch(event: ConflictLatchSetEvent): void {
  void stopLiveRowSequence(event.key, LIVE_ROW_STOP_LATCHED)
}

/**
 * The start entry, used by the collision ladder's replace
 * step (`replacePersonaRow`) and by later starters: forwards `request` to the
 * installed registry and answers its answer (`started`, `already-running`,
 * `closed`); the sequence runs in the background and this never waits for
 * it. A step-2 entry is the same call with the request's entry step 2. For a
 * persona held on `ErrInvalidFlags` that is not latched (the held gate,
 *): `held`, one line, nothing started and no agent-director
 * call. With no registry installed: `not-installed`, one line, nothing
 * started. While the installed retired-key store has the key recorded,
 * marked or not (`retiredKeyReadingOf`), the request is
 * forwarded with its retired-key flag set whatever the starter passed, so
 * the sequence's step-6 launch is a reuse spawn and no sequence for the key
 * ends in a `resume` (step 6 reads the store again too, for a key recorded
 * while the sequence runs). A request with no `retiredAtStart` is forwarded
 * with the store's reading and record generation now, which the step-6
 * reuse compares against. When the starter had not set the
 * retired-key flag of a recorded key, one line says so:
 *
 * [slack] live-row-sequence: <ref>: its key is retired, so the sequence carries the retired-key flag and ends in a reuse spawn, never a resume
 *
 * A request with no `belowCapAtStart` is forwarded with whether the persona
 * is below the restart cap now, read before anything else here, which
 * the step-6 launch compares against (`sequenceLaunchAttempt`): a sequence
 * started below the cap makes no launch once a read took the persona to it,
 * and one started at the cap (a restart's re-attempt at the cap handing off)
 * still launches.
 *
 * Never throws.
 */
export function startLiveRowSequence(request: LiveRowSequenceRequest): LiveRowSequenceStartEntryAnswer {
  // read before the sequence's first step, as the restart work reads
  // its own (`skipIfCapReachedDuringWork`).
  const belowCapAtStart = request.belowCapAtStart ?? !isAtCap(request.key, RESTART_FAILURE_CAP)
  const ref = request.ref ?? `persona=${request.key}`
  if (heldResult(request.key, ref, LIVE_ROW_SEQUENCE_START_SITE) !== undefined) {
    return LIVE_ROW_START_HELD
  }
  const registry = liveRowSequenceRegistry
  if (registry === undefined) {
    console.error(`${LIVE_ROW_SEQUENCE_LOG_PREFIX} ${ref}: no sequence registry is installed — nothing started`)
    return LIVE_ROW_START_NOT_INSTALLED
  }
  // (design A3): a latch re-check's run of the restart path's
  // decision that reaches a sequence completed with no refusal, so the latch
  // clears before the sequence, which stops for a latched persona, begins.
  if (holdsLatchRecheckPermit(request.key)) clearLatchBeforeOutcome(request.key)
  const answer = registry.start({ ...retiredKeyRequest(request, ref), belowCapAtStart })
  // a request that ends in a launch refused because an
  // old-life wait runs on its id arms its persona's retry timer.
  if (answer === LIVE_ROW_START_ALREADY_RUNNING && request.launches && registry.isNoLaunchRunning(request.instanceId)) {
    oldLifeWaitRefusal(request.key, ref, LIVE_ROW_SEQUENCE_START_SITE)
  }
  return answer
}

/**
 * `request` as the start entry forwards it: its
 * retired-key flag set when the installed store has its key recorded and the
 * starter had not set it, with one line; and, when the starter gave none, the
 * store's reading of the key with its record generation now
 * (`retiredKeyAttemptStartOf`), the start of the attempt the sequence's
 * step-6 reuse compares against. Never throws.
 */
function retiredKeyRequest(request: LiveRowSequenceRequest, ref: string): LiveRowSequenceRequest {
  const reading = retiredKeyReadingOf(request.key)
  const retiredAtStart = request.retiredAtStart ?? retiredKeyAttemptStartOf(request.key, reading)
  if (request.retiredKey || !reading.recorded) return { ...request, retiredAtStart }
  console.error(
    `${LIVE_ROW_SEQUENCE_LOG_PREFIX} ${ref}: its key is retired, so the sequence carries the retired-key flag and ends in a reuse spawn, never a resume`,
  )
  return { ...request, retiredKey: true, retiredAtStart }
}

/**
 * True while a live-row sequence runs for persona `key`:
 * from its start's answer until it settles, its step-6 launch included.
 * False with no registry installed. While it is true every launch path for
 * the persona but the sequence's own launch answers `sequence-waiting` with
 * no agent-director call, it blocks a retry of the persona's retry timer and
 * counts as in flight for the health tick, and a lost message reports
 * `restarting`.
 */
export function isLiveRowSequenceRunning(key: string): boolean {
  return liveRowSequenceRegistry?.isRunning(key) === true
}

/**
 * Stop persona `key`'s running live-row sequence with `reason` (
 * its latch, its teardown) through the installed registry. The stop
 * signal is set before this returns; the promise resolves true once the
 * sequence has settled (its call in flight returned), false at once when
 * none runs or no registry is installed. Never rejects.
 */
export function stopLiveRowSequence(key: string, reason: LiveRowSequenceStopReason): Promise<boolean> {
  return liveRowSequenceRegistry?.stop(key, reason) ?? Promise.resolve(false)
}

/**
 * The live-row sequence gate of the launch paths: while a
 * sequence runs for persona `key` and the persona is not latched (the
 * latched gate answers for a latched one), log one line and answer the
 * `sequence-waiting` result; otherwise undefined. The sequence's own launch
 * (`launchForLiveRowSequence`) never passes through it.
 */
function sequenceWaitingResult(key: string, ref: string, site: string): SpawnPersonaResult | undefined {
  if (!isLiveRowSequenceRunning(key)) return undefined
  if (latchGateReadingOf(key) !== undefined) return undefined
  // an old-life wait on P's own row launches no one, so P's
  // retry timer is armed at the refusal (`oldLifeWaitRefusal`).
  if (oldLifeWaitRefusal(key, ref, site)) {
    return { key, action: 'sequence-waiting', sequenceWaitingCause: SEQUENCE_WAITING_CAUSE_OLD_LIFE_HOLD }
  }
  console.error(
    `[slack] ${site}: not launching ${ref} — its live-row sequence runs; no agent-director call (sequence-waiting)`,
  )
  return { key, action: 'sequence-waiting' }
}

// ---------------------------------------------------------------------------
// The old-life gate
// ---------------------------------------------------------------------------

/** The wait on a held instance id was already running when the hold step asked: nothing was started. */
export const OLD_LIFE_HOLD_WAIT_RUNNING = 'running'

/** What the hold step did for one held instance id's wait: it was running, or `ensureOldLifeWait`'s answer. */
export type OldLifeHoldWaitStart = typeof OLD_LIFE_HOLD_WAIT_RUNNING | OldLifeWaitEnsureAnswer

/** One held instance id the hold step met, with what it did for its wait. */
export interface OldLifeHoldStepWait {
  readonly instanceId: string
  readonly wait: OldLifeHoldWaitStart
}

/**
 * The holds on persona `persona`'s working directory that hold it back
 * (bullet 3): each hold of the installed hold set whose
 * directory is the persona's working directory by real path and whose
 * instance id is not the persona's own `cscb_<key>`. A hold on the persona's
 * own row is exception (a destructive modify's same-key new half,
 * which waits by the retired-key rule through its live-row sequence,
 * or a held own row the restart path's reconnect adapter replaces
 * by that sequence), so it never holds the launch back here. None with no
 * hold set installed. Never throws.
 */
function launchHoldsOn(persona: OldLifeHoldPersona): OldLifeHold[] {
  const holds = oldLifeHolds
  if (holds === undefined) return []
  try {
    const own = personaInstanceId(persona.key)
    return holds.holdsOnDirectory(persona.working_directory).filter((hold) => hold.instanceId !== own)
  } catch {
    // Not reached (the hold set never throws).
    return []
  }
}

/**
 * The old-life hold step for persona `persona` at `site`, shared by the launch gate in
 * `spawnForPersona` (`oldLifeHoldResult`) and the restart path's old-life
 * hook (`RestartDeps.isHeldForOldLife`, bound in `main()`): when a hold other
 * than one on the persona's own row is on its working directory
 * (`launchHoldsOn`) and the persona is not latched (a latched persona meets
 * the latched gate instead):
 *   - the persona is recorded as waiting on each such hold
 *     (`OldLifeHoldSet.recordWaiting`), so the hold's end retries it at once;
 *   - each hold's wait is started when it is not running
 *     (`ensureOldLifeWait`); a wait already running on the id is left as it
 *     is, so a second launch starts none;
 *   - the persona's retry timer is armed with the held-for-an-old-life
 *     cause, uncounted (`armOldLifeHoldTimer`);
 *   - one line names the persona, the held directory, every held instance id
 *     with what was done for its wait, and the timer
 *     (`oldLifeHoldLaunchLine`);
 * and it answers true. Otherwise it answers false with nothing done. Makes
 * no agent-director call: no record
 * write precede or follow it. Never throws.
 *
 * With `options.latchRecheck`, asked by a latch re-check's own launch of the
 * persona, inside that re-check (`latchRecheckLaunch`,
 *): the persona is latched by design there, and the re-check is its
 * latched gate, so the step holds it back as above, with two differences:
 * it arms no retry timer (the latch keeps the timer stopped; the
 * re-check's own timer retries the persona) and its line says so.
 */
export function oldLifeHoldStep(
  persona: OldLifeHoldPersona,
  site: string,
  ref: string = keyRef(persona.key),
  options: { readonly latchRecheck?: boolean } = {},
): boolean {
  const holds = oldLifeHolds
  const held = launchHoldsOn(persona)
  if (holds === undefined || held.length === 0) return false
  const inLatchRecheck = options.latchRecheck === true && isInsideLatchRecheck(persona.key)
  if (!inLatchRecheck && personaLatchedNow(persona.key)) return false
  const waits: OldLifeHoldStepWait[] = []
  for (const hold of held) {
    try {
      holds.recordWaiting(hold.instanceId, persona.key)
    } catch {
      // Not reached (the hold set never throws).
    }
    waits.push({ instanceId: hold.instanceId, wait: startOldLifeWaitUnlessRunning(hold.instanceId) })
  }
  if (inLatchRecheck) {
    console.error(oldLifeHoldLaunchLine(site, ref, held[0]!.realDirectory, waits, false, true))
    return true
  }
  console.error(oldLifeHoldLaunchLine(site, ref, held[0]!.realDirectory, waits, armOldLifeHoldTimer(persona.key)))
  return true
}

/**
 * Arm persona `key`'s retry timer with the held-for-an-old-life cause
 * (`armOldLifeWaiterAnswer`), answering the old-life hold lines' `armed`:
 * true when armed, `OLD_LIFE_HOLD_ARM_SKIPPED` when the arm was skipped on
 * purpose (with its own line first), false when an arm was asked for and not
 * made. Never throws.
 */
function armOldLifeHoldTimer(key: string): boolean | typeof OLD_LIFE_HOLD_ARM_SKIPPED {
  const answer = armOldLifeWaiterAnswer(key)
  return answer === OLD_LIFE_WAITER_ARMED ? true : answer === OLD_LIFE_WAITER_SKIPPED ? OLD_LIFE_HOLD_ARM_SKIPPED : false
}

/**
 * Start the wait on held instance id `instanceId` unless one already runs
 * there (one wait per held instance id): `running` with no
 * call when the registry's no-launch query finds it running, otherwise
 * `ensureOldLifeWait`'s answer. Never throws.
 */
function startOldLifeWaitUnlessRunning(instanceId: string): OldLifeHoldWaitStart {
  if (liveRowSequenceRegistry?.isNoLaunchRunning(instanceId) === true) return OLD_LIFE_HOLD_WAIT_RUNNING
  return ensureOldLifeWait(instanceId)
}

/** {@link oldLifeHoldLaunchLine}'s `armed` for a persona the step skipped on purpose (latched, held, not up or not applied). */
export const OLD_LIFE_HOLD_ARM_SKIPPED = 'skipped'

/** {@link oldLifeHoldLaunchLine}'s timer phrase for a skipped arm: a skip, never a failure. */
export const OLD_LIFE_HOLD_SKIPPED_TIMER_PHRASE =
  'its retry timer is not armed: the step skips this persona, as the line before says'

/**
 * The old-life hold step's line: the persona, the
 * held directory (its real path), each held instance id with what was done
 * for its wait (`running`, or `ensureOldLifeWait`'s answer), and whether its
 * retry timer was armed:
 *
 * [slack] <site>: not launching <ref> — its working directory "<D>" is held for an old life that may still be running (instanceId="<id>": wait <started|running|already-running|closed|not-held|not-installed>[, …]); waiting on it, its retry timer is armed (held-for-old-life); no agent-director call (sequence-waiting)
 *
 * `… its retry timer could not be armed …` when an arm was asked for and
 * failed; {@link OLD_LIFE_HOLD_SKIPPED_TIMER_PHRASE} when `armed` is
 * {@link OLD_LIFE_HOLD_ARM_SKIPPED} (the step skipped the arm on purpose for
 * a persona that is latched, held on `ErrInvalidFlags`, not up or not
 * applied, and logged that skip's own line first); and, with
 * `inLatchRecheck` (the step asked inside the persona's latch re-check,
 * which arms nothing), `… its retry timer is not armed: it is latched, and
 * its latch re-check retries it …`. Pure.
 */
export function oldLifeHoldLaunchLine(
  site: string,
  ref: string,
  directory: string,
  waits: readonly OldLifeHoldStepWait[],
  armed: boolean | typeof OLD_LIFE_HOLD_ARM_SKIPPED,
  inLatchRecheck = false,
): string {
  const quote = (text: string): string => JSON.stringify(renderLogMessageText(text))
  const held = waits.map((w) => `instanceId=${quote(w.instanceId)}: wait ${w.wait}`).join(', ')
  const timer = inLatchRecheck
    ? 'its retry timer is not armed: it is latched, and its latch re-check retries it'
    : armed === OLD_LIFE_HOLD_ARM_SKIPPED
      ? OLD_LIFE_HOLD_SKIPPED_TIMER_PHRASE
      : armed
        ? `its retry timer is armed (${UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD})`
        : 'its retry timer could not be armed'
  return (
    `[slack] ${site}: not launching ${ref} — its working directory ${quote(directory)} is held for an old life that may still be running ` +
    `(${held}); waiting on it, ${timer}; no agent-director call (sequence-waiting)`
  )
}

/**
 * The old-life gate of `spawnForPersona` (bullet 3):
 * when the hold step holds persona `persona` back (`oldLifeHoldStep`), the
 * `sequence-waiting` result with the old-life cause, which `launchSession`
 * answers with the uncounted `'refused'`, so the retry timer the step armed
 * stays armed; otherwise undefined.
 */
function oldLifeHoldResult(persona: Persona, ref: string, site: string): SpawnPersonaResult | undefined {
  if (!oldLifeHoldStep(persona, site, ref)) return undefined
  return { key: persona.key, action: 'sequence-waiting', sequenceWaitingCause: SEQUENCE_WAITING_CAUSE_OLD_LIFE_HOLD }
}

/** What `createOldLifeHoldEndRetry` is given (production: `main()`). */
export interface OldLifeHoldEndRetryDeps {
  /**
   * Run persona `key`'s retry at once (production: the retry controller's
   * `runNow`, with the held-for-an-old-life cause and the hold-ended label).
   * A throw is logged and the next persona is still retried.
   */
  readonly runNow: (key: string) => unknown
  /** Whether persona `key` is in the applied configuration now (production: `getAppliedPersona`). A throw counts as not applied. */
  readonly isApplied: (key: string) => boolean
}

/**
 * The old-life hold set's end observer that retries the waiting personas
 * ("once the hold ends, each persona that waited on it is
 * retried at once"). `main()` registers it on the hold set after the session
 * manager's own observer (`setOldLifeHolds`), so the hold's wait is stopped
 * first. For each persona recorded as waiting on the hold that
 * ended (`OldLifeHold.waiting`, recorded by the hold step, by a launch
 * refused because the wait runs on the persona's own row, and by the
 * reconnect's held-row guard), in key order:
 *   - a persona whose own `cscb_<key>` is the held id, while the wait the
 *     hold's end stopped there has not settled (`pendingOldLifeHoldEndStop`),
 *     is retried once that stopped wait has settled, so neither its sequence
 *     gate nor its retry's block cause still finds the wait running; it is
 *     then checked as below, with its own line
 *     (`oldLifeHoldEndSettledRetryLine`);
 *   - any other persona still in the applied configuration, not latched,
 *     not held on `ErrInvalidFlags` and up is retried at once
 *     (`deps.runNow`); a persona torn down or removed, latched, held or not
 * up (each stops its timer) is not (`retryOldLifeWaiter`).
 * One line names them all:
 *
 * [slack] old-life hold: ended for instanceId="<id>" — retrying its waiting personas at once: <keys|none>[; once the stopped wait on its own row has settled: <key>][; not retried: <key> (<not applied|latched|held on ErrInvalidFlags|not up|its retry failed: <error>>)[, …]]
 *
 * Makes no agent-director call itself; never throws.
 */
export function createOldLifeHoldEndRetry(deps: OldLifeHoldEndRetryDeps): OldLifeHoldEndObserver {
  return (hold) => {
    try {
      const retried: string[] = []
      const deferred: string[] = []
      const skipped: string[] = []
      const stopped = pendingOldLifeHoldEndStop(hold.instanceId)
      for (const key of hold.waiting) {
        if (stopped !== undefined && personaInstanceId(key) === hold.instanceId) {
          deferred.push(key)
          retryOldLifeWaiterOnceSettled(deps, hold.instanceId, key, stopped)
          continue
        }
        const notRetried = retryOldLifeWaiter(deps, key)
        if (notRetried === undefined) retried.push(key)
        else skipped.push(`${key} (${notRetried})`)
      }
      console.error(oldLifeHoldEndRetryLine(hold.instanceId, retried, skipped, deferred))
    } catch (err) {
      // Not reached: every step above is guarded.
      console.error(`${OLD_LIFE_HOLD_LOG_PREFIX} retrying the waiting personas of instanceId=${hold.instanceId} failed: ${describeThrownValue(err)}`)
    }
  }
}

/** Why a waiting persona was not retried at a hold's end: it is no longer in the applied configuration. */
export const OLD_LIFE_HOLD_END_NOT_RETRIED_NOT_APPLIED = 'not applied'

/** Why a waiting persona was not retried at a hold's end: it is latched. */
export const OLD_LIFE_HOLD_END_NOT_RETRIED_LATCHED = 'latched'

/** Why a waiting persona was not retried at a hold's end: it is held on `ErrInvalidFlags`. */
export const OLD_LIFE_HOLD_END_NOT_RETRIED_HELD = 'held on ErrInvalidFlags'

/** Why a waiting persona was not retried at a hold's end: it is not up, so its bring-up owns it. */
export const OLD_LIFE_HOLD_END_NOT_RETRIED_NOT_UP = 'not up'

/** The head of why a waiting persona was not retried at a hold's end when its retry threw; what it threw follows. */
export const OLD_LIFE_HOLD_END_RETRY_FAILED_PREFIX = 'its retry failed: '

/**
 * Retry persona `key`, waiting on a hold that ended, now (
 * `createOldLifeHoldEndRetry`): when it is still in the applied
 * configuration, not latched, not held on `ErrInvalidFlags` and up,
 * `deps.runNow(key)` and undefined; otherwise why it was not retried
 * (`OLD_LIFE_HOLD_END_NOT_RETRIED_NOT_APPLIED`, `…_LATCHED`, `…_HELD`,
 * `…_NOT_UP`, or `OLD_LIFE_HOLD_END_RETRY_FAILED_PREFIX` and what the retry
 * threw). the timer stays stopped while P is latched, held or not
 * up. Never throws.
 */
function retryOldLifeWaiter(deps: OldLifeHoldEndRetryDeps, key: string): string | undefined {
  let applied: boolean
  try {
    applied = deps.isApplied(key) === true
  } catch {
    applied = false
  }
  if (!applied) return OLD_LIFE_HOLD_END_NOT_RETRIED_NOT_APPLIED
  if (personaLatchedNow(key)) return OLD_LIFE_HOLD_END_NOT_RETRIED_LATCHED
  if (heldGateReadingOf(key) !== undefined) return OLD_LIFE_HOLD_END_NOT_RETRIED_HELD
  if (!personaUpNow(key)) return OLD_LIFE_HOLD_END_NOT_RETRIED_NOT_UP
  try {
    deps.runNow(key)
    return undefined
  } catch (err) {
    return `${OLD_LIFE_HOLD_END_RETRY_FAILED_PREFIX}${describeThrownValue(err)}`
  }
}

/**
 * Retry persona `key`, waiting on the hold on its own row `instanceId`, once
 * the wait the hold's end stopped there (`stopped`) has settled (
 * `createOldLifeHoldEndRetry`), with one line
 * (`oldLifeHoldEndSettledRetryLine`). Never throws; the promise it chains
 * never rejects.
 */
function retryOldLifeWaiterOnceSettled(
  deps: OldLifeHoldEndRetryDeps,
  instanceId: string,
  key: string,
  stopped: Promise<boolean>,
): void {
  const retry = (): void => {
    try {
      console.error(oldLifeHoldEndSettledRetryLine(instanceId, key, retryOldLifeWaiter(deps, key)))
    } catch (err) {
      // Not reached: `retryOldLifeWaiter` never throws.
      console.error(`${OLD_LIFE_HOLD_LOG_PREFIX} retrying persona=${key} after the wait on instanceId=${instanceId} settled failed: ${describeThrownValue(err)}`)
    }
  }
  void stopped.then(retry, retry)
}

/**
 * The line of a persona retried once the wait a hold's end stopped on its
 * own row has settled (`createOldLifeHoldEndRetry`):
 * `notRetried` is undefined when it was retried, otherwise why not:
 *
 * [slack] old-life hold: the stopped wait on instanceId="<id>" has settled — persona=<key> retried at once
 * [slack] old-life hold: the stopped wait on instanceId="<id>" has settled — persona=<key> not retried (<why>)
 *
 * Pure.
 */
export function oldLifeHoldEndSettledRetryLine(instanceId: string, key: string, notRetried: string | undefined): string {
  const what = notRetried === undefined ? 'retried at once' : `not retried (${notRetried})`
  return `${OLD_LIFE_HOLD_LOG_PREFIX} the stopped wait on instanceId=${JSON.stringify(renderLogMessageText(instanceId))} has settled — persona=${key} ${what}`
}

/**
 * The end-retry observer's line (`createOldLifeHoldEndRetry`):
 * `retried` were retried at once, `skipped` were not (each with why), and
 * `deferred` wait on the hold on their own row and are retried once the
 * wait the hold's end stopped there has settled:
 *
 * [slack] old-life hold: ended for instanceId="<id>" — retrying its waiting personas at once: <keys|none>[; once the stopped wait on its own row has settled: <keys>][; not retried: <key> (<why>)[, …]]
 *
 * Pure.
 */
export function oldLifeHoldEndRetryLine(
  instanceId: string,
  retried: readonly string[],
  skipped: readonly string[],
  deferred: readonly string[] = [],
): string {
  const now = retried.length === 0 ? 'none' : retried.join(', ')
  const later = deferred.length === 0 ? '' : `; once the stopped wait on its own row has settled: ${deferred.join(', ')}`
  const not = skipped.length === 0 ? '' : `; not retried: ${skipped.join(', ')}`
  return `${OLD_LIFE_HOLD_LOG_PREFIX} ended for instanceId=${JSON.stringify(renderLogMessageText(instanceId))} — retrying its waiting personas at once: ${now}${later}${not}`
}

/**
 * The persona teardown's old-life step (
 * `PersonaLifecycleDeps.forgetOldLifeWaits`): forget persona `key` from
 * every hold's waiting record (`OldLifeHoldSet.forgetWaiting`), so the
 * hold's end never retries it; then, for each hold it was recorded as
 * waiting on, stop that hold's wait (the registry's `stopNoLaunch`, reason
 * `teardown`) only when no persona left in the applied configuration waits
 * on the hold: none recorded as waiting on it and still applied, and none
 * whose working directory is the held directory or whose own row is the
 * held row (`oldLifeWaitingPersonas`). A destructive modify's new half,
 * still applied under the key, counts as one that waits. One line per such
 * hold (`oldLifeWaitTeardownLine`). Resolves once each wait it stopped has
 * settled; with no hold set installed, at once. Makes no agent-director
 * call; never rejects.
 */
export async function forgetOldLifeWaits(key: string): Promise<void> {
  const holds = oldLifeHolds
  if (holds === undefined) return
  const stops: Promise<boolean>[] = []
  try {
    const waitedOn = holds.snapshot().filter((hold) => hold.waiting.includes(key))
    holds.forgetWaiting(key)
    for (const hold of waitedOn) {
      const others = remainingOldLifeWaiters(hold.instanceId)
      const registry = liveRowSequenceRegistry
      const running = registry?.isNoLaunchRunning(hold.instanceId) === true
      if (others.length === 0 && running) stops.push(registry!.stopNoLaunch(hold.instanceId, LIVE_ROW_STOP_TEARDOWN))
      console.error(oldLifeWaitTeardownLine(key, hold.instanceId, others, running))
    }
  } catch (err) {
    // Not reached (the hold set and the registry never throw).
    console.error(`${OLD_LIFE_WAIT_LOG_PREFIX} persona=${key}: forgetting its old-life waits failed: ${describeThrownValue(err)}`)
  }
  await Promise.all(stops.map((stop) => stop.catch(() => false)))
}

/**
 * The applied personas that still wait on the hold on `instanceId`, by key, sorted: each recorded as waiting on it that the
 * installed bindings' configuration does not show outside the applied set
 * (`isKnownUnapplied`), and each the waits-on query finds
 * (`oldLifeWaitingPersonas`). Never throws.
 */
function remainingOldLifeWaiters(instanceId: string): string[] {
  const keys = new Set<string>()
  try {
    for (const key of oldLifeHolds?.holdOf(instanceId)?.waiting ?? []) if (!isKnownUnapplied(key)) keys.add(key)
    for (const persona of oldLifeWaitingPersonas(instanceId)) keys.add(persona.key)
  } catch {
    // Not reached (the hold set never throws).
  }
  return [...keys].sort()
}

/**
 * The teardown's old-life line for one hold persona `key` was recorded as
 * waiting on (`forgetOldLifeWaits`): `others` are the applied
 * personas that still wait on it, `running` whether its wait ran:
 *
 * [slack] old-life-wait: persona=<key> torn down — forgotten as waiting on instanceId="<id>"; the wait is stopped: no other persona waits on the hold
 * [slack] old-life-wait: persona=<key> torn down — forgotten as waiting on instanceId="<id>"; no wait runs on it, and no other persona waits on the hold
 * [slack] old-life-wait: persona=<key> torn down — forgotten as waiting on instanceId="<id>"; the wait goes on: <keys> still wait on the hold
 * [slack] old-life-wait: persona=<key> torn down — forgotten as waiting on instanceId="<id>"; no wait runs on it; <keys> still wait on the hold
 *
 * Pure.
 */
export function oldLifeWaitTeardownLine(key: string, instanceId: string, others: readonly string[], running: boolean): string {
  const what =
    others.length > 0
      ? `${running ? 'the wait goes on: ' : 'no wait runs on it; '}${others.join(', ')} still wait on the hold`
      : running
        ? 'the wait is stopped: no other persona waits on the hold'
        : 'no wait runs on it, and no other persona waits on the hold'
  return `${OLD_LIFE_WAIT_LOG_PREFIX} persona=${key} torn down — forgotten as waiting on instanceId=${JSON.stringify(renderLogMessageText(instanceId))}; ${what}`
}

// ---------------------------------------------------------------------------
// The live-row sequence's final launch and its dependencies
// ---------------------------------------------------------------------------

/** What the sequence-launch entry is asked for. */
export interface LiveRowSequenceLaunchRequest {
  /** Validated Agent from the final row that decided this resume. */
  readonly runningAgent?: RunningAgent
  /** Step 6's launch kind (`decideLiveRowLaunchKind`, `src/live-row-sequence.ts`). */
  readonly kind: LiveRowSequenceLaunchKind
  /** The row state the sequence last read (`ended`, `missing` or no row): the state a latch records. */
  readonly lastRead: LatchRowState
  /**
   * The sequence's stop signal: once it is set (P's latch,
   * its teardown, shutdown), the entry stops waiting for another launch of P
   * and makes no call. Absent: only the latched gate holds the launch back.
   */
  readonly stop?: LiveRowSequenceStopSignal
  /**
   * The store's reading of the key when the sequence's launch attempt began
   * (the request's `retiredAtStart`), which the reuse
   * compares against at its success. Absent: read just before the reuse's call.
   */
  readonly retiredAtStart?: RetiredKeyAttemptStart
  /**
   * Whether the persona was below the restart cap when the sequence started
   * (the request's `belowCapAtStart`). True: the entry makes no call
   * when the persona is at the cap now. False or absent: no cap check.
   */
  readonly belowCapAtStart?: boolean
  /**
   * What the sequence's final row showed of its Agent against the
   * persona's, for the reuse's success line only (`ReuseSpawnOptions.rowAgent`);
   * absent with no row.
   */
  readonly rowAgent?: RowAgentKind
}

/** The entry's answer when it made no launch: a reuse collision, a collision of the plain spawn after `resume`'s `ErrSpawnNotFound`, `ErrSpawnNotResumable`, the sequence stopped, the persona reached the restart cap while the sequence ran. */
export interface LiveRowSequenceNotLaunched {
  readonly key: string
  readonly action: typeof LIVE_ROW_OUTCOME_NOT_LAUNCHED
  readonly reason: LiveRowSequenceNotLaunchedReason
}

/** What the sequence-launch entry answers: the launch's result, or that no launch was made. */
export type LiveRowSequenceLaunchEntryResult = SpawnPersonaResult | LiveRowSequenceNotLaunched


export async function launchForLiveRowSequence(
  persona: Persona,
  config: PersonaConfig,
  request: LiveRowSequenceLaunchRequest,
): Promise<LiveRowSequenceLaunchEntryResult> {
  const { key } = persona
  const ref = personaRef(persona)
  if (inFlightLaunches.has(key)) {
    console.error(
      `${LIVE_ROW_SEQUENCE_LOG_PREFIX} a launch for ${ref} is in flight — the sequence's launch waits for it to settle`,
    )
  }
  while (inFlightLaunches.has(key) && request.stop?.reason === undefined) await whenLaunchSettledOrStopped(key, request.stop)
  // a sequence stopped meanwhile (its teardown, shutdown, the
  // latch) makes no call; nothing is registered as in flight.
  const stoppedFor = request.stop?.reason
  if (stoppedFor !== undefined) {
    console.error(
      `${LIVE_ROW_SEQUENCE_LOG_PREFIX} not launching ${ref} — the sequence was stopped (${stoppedFor}); no agent-director call`,
    )
    return { key, action: LIVE_ROW_OUTCOME_NOT_LAUNCHED, reason: LIVE_ROW_NOT_LAUNCHED_STOPPED }
  }
  const launch = sequenceLaunchAttempt(persona, config, request, ref)
  // A call that joins this launch gets a launch result; no launch, and any
  // failure that is not stopping, read as `retrying`.
  const asLaunch: Promise<SpawnPersonaResult> = launch.then((result) => {
    if (result.action === LIVE_ROW_OUTCOME_NOT_LAUNCHED || isUnstoppedFailure(result)) return { key, action: SPAWN_ACTION_RETRYING }
    return result
  })
  inFlightLaunches.set(key, asLaunch)
  try {
    return await launch
  } finally {
    if (inFlightLaunches.get(key) === asLaunch) {
      inFlightLaunches.delete(key)
      cancelledLaunchWaits.delete(key)
    }
  }
}

/**
 * Resolves once the launch in flight for persona `key` has settled, or once
 * `stop` is set, whichever comes first; at once when neither is pending.
 * Never rejects.
 */
function whenLaunchSettledOrStopped(key: string, stop: LiveRowSequenceStopSignal | undefined): Promise<void> {
  if (stop === undefined) return whenLaunchSettled(key)
  return new Promise<void>((resolve) => {
    const unsubscribe = stop.onStop(() => resolve())
    void whenLaunchSettled(key).then(() => {
      unsubscribe()
      resolve()
    })
  })
}

/** Whether `result` is `failed` and not stopping. */
function isUnstoppedFailure(result: SpawnPersonaResult): boolean {
  return result.action === 'failed' && result.stopping !== true
}

/**
 * Whether the entry counts `result` as a launch failure: `failed`, not stopping, and marked `countedClass` (its class is
 * LAUNCH FAILURE or DIRECTORY).
 */
function sequenceLaunchCounted(result: SpawnPersonaResult): boolean {
  return isUnstoppedFailure(result) && result.countedClass === true
}

/** The site the sequence-launch entry's held line names. */
const LIVE_ROW_SEQUENCE_LAUNCH_SITE = 'launchForLiveRowSequence'

/**
 * The sequence-launch entry's line when persona `ref` reached the restart cap
 * while its sequence ran: below the cap when the sequence started and
 * at it now, so no agent-director call, nothing counted or armed, and the
 * sequence ends without its launch (`capped`). Pure.
 *
 * [slack] live-row-sequence: not launching <ref> — the persona reached the restart cap while its sequence ran; no agent-director call, nothing counted or armed; the sequence ends without its launch
 */
export function sequenceLaunchAtCapLine(ref: string): string {
  return `${LIVE_ROW_SEQUENCE_LOG_PREFIX} not launching ${ref} — the persona reached the restart cap while its sequence ran; no agent-director call, nothing counted or armed; the sequence ends without its launch`
}

/** The sequence launch's gates, then its call as a launch attempt for the persona, then its count. Never throws. */
async function sequenceLaunchAttempt(
  persona: Persona,
  config: PersonaConfig,
  request: LiveRowSequenceLaunchRequest,
  ref: string,
): Promise<LiveRowSequenceLaunchEntryResult> {
  const { key } = persona
  const latched = latchGateReadingOf(key)
  if (latched !== undefined) {
    console.error(latchedLaunchSkipLine(LIVE_ROW_SEQUENCE_LOG_PREFIX, ref, latched.latchCase, latched.failure))
    return { key, action: 'latched' }
  }
  // a persona held on ErrInvalidFlags gets no launch.
  const held = heldResult(key, ref, LIVE_ROW_SEQUENCE_LAUNCH_SITE)
  if (held !== undefined) return held
  // nor does a persona that reached the restart cap while its
  // sequence ran. A read of P's row (the sequence's own `get` included) can
  // count P's resumed launch as failed, its row ended before reporting in,
  // and reach the cap; no launch may follow it. A P already at the cap when
  // its sequence started (a restart's re-attempt at the cap) is launched.
  if (request.belowCapAtStart === true && isAtCap(key, RESTART_FAILURE_CAP)) {
    console.error(sequenceLaunchAtCapLine(ref))
    return { key, action: LIVE_ROW_OUTCOME_NOT_LAUNCHED, reason: LIVE_ROW_NOT_LAUNCHED_CAPPED }
  }
  // nor is P launched into a working directory an
  // old life that may still run holds (a hold on P's own row excepted: the
  // sequence's own reads have ended it by now); the hold step records P as
  // waiting, starts the hold's wait and arms P's retry timer, and the
  // sequence ends without its launch.
  const oldLifeHeld = oldLifeHoldResult(persona, ref, LIVE_ROW_SEQUENCE_LAUNCH_SITE)
  if (oldLifeHeld !== undefined) return oldLifeHeld
  const configDir = checkLaunchConfigDir(persona)
  if (!configDir.ok) {
    deferLaunchForConfigDir(persona, configDir)
    return deferredResult(persona, configDir)
  }
  if (isDryRun()) {
    console.error(`[slack] dry-run: skipping the live-row sequence's ${request.kind} for ${ref}`)
    return { key, action: 'no-op' }
  }
  endPromptRowDeferral(key)
  // the launch is a launch attempt for the persona.
  const result = await runInAttempt(key, 'launch', async (attempt) => {
    const called = await sequenceLaunchCall(persona, config, request, ref)
    return called.action === LIVE_ROW_OUTCOME_NOT_LAUNCHED ? called : retryingWhenArmed(called, attempt)
  })
  if (result.action !== LIVE_ROW_OUTCOME_NOT_LAUNCHED) countLaunchOutsideRestartWork(key, ref, result, LIVE_ROW_SEQUENCE_LOG_PREFIX)
  return result
}

/**
 * Count once, by class, the `result` of a launch of persona `key` whose
 * result does not come back through the restart path's `launchSession`
 * the live-row
 * sequence's step-6 launch (`sequenceLaunchAttempt`) and a latch re-check's
 * own retry (`latchRecheckLaunch`), as the restart path counts a
 * launch result (`recordLaunchResultOutsideRestartWork`): a success records
 * a success; a `failed` result that is not stopping and is marked
 * `countedClass` (LAUNCH FAILURE or DIRECTORY) records one counted launch
 * failure (the cap notice at the cap); any other `failed` result and a
 * retrying, latched, held or deferred result record nothing. A `resumed`
 * result is not counted now: it is handed to its record
 * (`countResumeWhenSettled`), counted once its row reports in or ends
 * before it does. `head` heads the line logged if counting throws. Never
 * throws.
 */
function countLaunchOutsideRestartWork(key: string, ref: string, result: SpawnPersonaResult, head: string): void {
  if (!personaEligibleNow(key)) return
  if (result.action === 'resumed') {
    countResumeWhenSettled(key)
    return
  }
  const succeeded = LIVE_ROW_LAUNCH_SUCCESS_ACTIONS.has(result.action)
  if (!succeeded && !sequenceLaunchCounted(result)) return
  try {
    recordLaunchResultOutsideRestartWork(key, succeeded)
  } catch (err) {
    console.error(`${head} counting the launch of ${ref} failed: ${describeThrownValue(err)}`)
  }
}

/**
 * The sequence launch's call: the `resume` leg through the one `resume`
 * outcome handler (`resumeAtSite`), or the reuse. A fallback spawn uses the
 * same persona/configuration and a new preparation. Never throws.
 */
async function sequenceLaunchCall(
  persona: Persona,
  config: PersonaConfig,
  request: LiveRowSequenceLaunchRequest,
  ref: string,
): Promise<LiveRowSequenceLaunchEntryResult> {
  const { key } = persona
  if (request.kind === LIVE_ROW_LAUNCH_REUSE) return sequenceReuse(persona, config, request.lastRead, request.retiredAtStart, request.rowAgent)
  console.error(`${LIVE_ROW_SEQUENCE_LOG_PREFIX} resuming ${ref}`)
  // (HO rev 28): the handler's
  // `resumeFailedAt` marks an `ErrTmuxSessionCreate` result `countedClass`
  // (`countLaunchOutsideRestartWork` counts it) and arms the persona's retry timer at
  // once in pending-only mode itself; a DIRECTORY failure is marked
  // `countedClass` here; any other failure is not counted.
  return resumeAtSite<LiveRowSequenceLaunchEntryResult>({
    persona,
    runningAgent: request.runningAgent,
    isStartup: false,
    ref,
    lastRead: request.lastRead,
    config,
    head: LIVE_ROW_SEQUENCE_LOG_PREFIX,
    marksDirectoryCounted: true,
    noTranscript: async (err) => {
      console.error(
        `${LIVE_ROW_SEQUENCE_LOG_PREFIX} ${describeAgentDirectorFailure(err)} on resume for ${ref} — going on to a reuse spawn of the same id; nothing is deleted`,
      )
      // after ErrJsonlMissing the diagnosis runs first.
      const reused = await noTranscriptReuse(persona, config, err, {
        isStartup: false,
        lastRead: request.lastRead,
        retiredAtStart: request.retiredAtStart,
        rowAgent: request.rowAgent,
      })
      return sequenceReuseAnswer(persona, reused)
    },
    notResumable: (err) => sequenceNotResumable(key, ref, err),
    plainSpawnCollided: () => Promise.resolve(sequenceSpawnCollision(persona)),
  })
}

/**
 * The collision row of the plain spawn the live-row sequence's step-6
 * `resume` leg makes after `ErrSpawnNotFound`: the row turned live, so nothing was launched. No
 * get-then-act runs inside the sequence, which would be a second launch path
 * for the persona while its sequence runs: one line and the not-launched
 * answer `spawn-collision`, so the sequence ends without its launch, counts
 * nothing and arms the persona's retry timer with the collision cause, and
 * that retry's run of the restart path's decision is the get-then-act (its
 * ladder's plain first spawn collides and goes on to the collision `get`),
 * as for a reuse collision there. Never the spawn-failure notice.
 */
function sequenceSpawnCollision(persona: Persona): LiveRowSequenceNotLaunched {
  const { key } = persona
  console.error(
    `${LIVE_ROW_SEQUENCE_LOG_PREFIX} the ${RESUME_NOT_FOUND_SPAWN_WHAT} of ${personaRef(persona)} collided with a live row — nothing launched, no spawn-failure notice, nothing counted; the sequence ends without its launch, and the retry it arms runs get-then-act`,
  )
  return { key, action: LIVE_ROW_OUTCOME_NOT_LAUNCHED, reason: LIVE_ROW_NOT_LAUNCHED_SPAWN_COLLISION }
}

/** The outcome of the step-6 `resume`'s `ErrSpawnNotResumable` when the re-read latched the persona. */
export const SEQUENCE_NOT_RESUMABLE_LATCHED_OUTCOME = 'the persona is latched: no second sequence; the sequence stops with nothing armed'

/** The outcome of the step-6 `resume`'s `ErrSpawnNotResumable` on a row re-read `pending`. */
export const SEQUENCE_NOT_RESUMABLE_PENDING_OUTCOME =
  'a launch in progress: no second sequence and no further call; the sequence ends without its launch, nothing counted or posted'

/** The outcome of the step-6 `resume`'s `ErrSpawnNotResumable` when the re-read found a lost race. */
export const SEQUENCE_NOT_RESUMABLE_LOST_RACE_OUTCOME = `a lost race: no second sequence and no further call; the sequence ends without its launch (cause=${UNAVAILABLE_RETRY_CAUSE_LOST_RACE} unless the persona is latched), nothing counted`

/**
 * The not-resumable step at the live-row sequence's own step-6 `resume`
 * the `ErrSpawnNotResumable` starts no
 * second sequence. One re-read and its decision with the sequence barred
 * (`notResumableStep`), one line (`spawnNotResumableLine`, naming no dead
 * evidence: the sequence carries none), and a not-launched answer, so the
 * sequence ends without its launch and nothing is counted:
 *   - the re-read latched the persona: `not-resumable-latched`, which the
 *     sequence ends as stopped for the latch, nothing armed;
 *   - `pending`: `not-resumable-pending`, nothing counted or posted; the
 * sequence's end arms the other-end cause;
 *   - any other state, no row, or a refused read (the shared read's own error
 *     rows applying): `not-resumable`, a lost race; the sequence's end arms
 *     the lost-race cause.
 * No kill, delete or launch follows. Never throws.
 */
async function sequenceNotResumable(key: string, ref: string, err: unknown): Promise<LiveRowSequenceNotLaunched> {
  const decision = await notResumableStep(key, ref, { site: LIVE_ROW_SEQUENCE_SITE, sequenceBarred: true })
  if (decision.reread.kind === ROW_REREAD_SKIPPED || !personaEligibleNow(key)) {
    return { key, action: LIVE_ROW_OUTCOME_NOT_LAUNCHED, reason: LIVE_ROW_NOT_LAUNCHED_STOPPED }
  }
  const [reason, outcome]: readonly [LiveRowSequenceNotLaunchedReason, string] =
    decision.answer === NOT_RESUMABLE_LATCHED
      ? [LIVE_ROW_NOT_LAUNCHED_NOT_RESUMABLE_LATCHED, SEQUENCE_NOT_RESUMABLE_LATCHED_OUTCOME]
      : decision.answer === NOT_RESUMABLE_PENDING
        ? [LIVE_ROW_NOT_LAUNCHED_NOT_RESUMABLE_PENDING, SEQUENCE_NOT_RESUMABLE_PENDING_OUTCOME]
        : [LIVE_ROW_NOT_LAUNCHED_NOT_RESUMABLE, SEQUENCE_NOT_RESUMABLE_LOST_RACE_OUTCOME]
  console.error(spawnNotResumableLine(LIVE_ROW_SEQUENCE_LOG_PREFIX, ref, describeAgentDirectorFailure(err), decision.reread, undefined, outcome))
  return { key, action: LIVE_ROW_OUTCOME_NOT_LAUNCHED, reason }
}

/**
 * The sequence's reuse spawn (`reuseSpawnForPersona`) of the `reuse` kind,
 * with `lastRead`, the row state the sequence last read; `retiredAtStart`, the
 * store's reading of the key when the sequence's launch attempt began
 * Its answer is read as `sequenceReuseAnswer` reads it.
 * Never throws.
 */
async function sequenceReuse(
  persona: Persona,
  config: PersonaConfig,
  lastRead: LatchRowState,
  retiredAtStart: RetiredKeyAttemptStart | undefined,
  rowAgent: RowAgentKind | undefined,
): Promise<LiveRowSequenceLaunchEntryResult> {
  return sequenceReuseAnswer(
    persona,
    await reuseSpawnForPersona(persona, config, { isStartup: false, lastRead, retiredAtStart, rowAgent }),
  )
}

/**
 * A reuse spawn's answer at the sequence's launch, of either leg: its
 * collided answer becomes the not-launched answer `reuse-collision`: no further launch, nothing counted; any other answer is
 * the launch's result.
 */
function sequenceReuseAnswer(persona: Persona, result: ReuseSpawnResult): LiveRowSequenceLaunchEntryResult {
  const { key } = persona
  if (!isReuseSpawnCollided(result)) return result
  console.error(
    `${LIVE_ROW_SEQUENCE_LOG_PREFIX} the reuse spawn of ${personaRef(persona)} collided with a live row — no further launch, nothing counted; the sequence ends without its launch`,
  )
  return { key, action: LIVE_ROW_OUTCOME_NOT_LAUNCHED, reason: LIVE_ROW_NOT_LAUNCHED_REUSE_COLLISION }
}

/** What the live-row sequence's dependency builder is given (per-server instances). */
export interface LiveRowSequenceDepsInput {
  /** The server's kill-failure alerts (over its episodes instance); absent: the installed ones (`setKillFailureAlerts`). */
  readonly killFailureAlerts?: KillFailureAlerts
  /** The retry controller's arm (or a recorder in front of it). */
  readonly retryArm: UnavailableRetryTriggerSink
  /** The sequence's clock: its waits and its kills' waits between tries. */
  readonly clock: NeverEarlyWaitClock
  /** Where the sequence's own lines go. */
  readonly log: (line: string) => void
  /** The applied configuration now, read at each call. */
  readonly appliedConfig: () => PersonaConfig | null | undefined
}

/**
 * The retry cause label each of the sequence's arm causes arms with. Its type holds each label to its cause's own string, so
 * the sequence's end line and the retry controller's lines name a cause alike.
 */
const LIVE_ROW_SEQUENCE_ARM_CAUSE_LABELS: { readonly [C in LiveRowSequenceArmCause]: C } = Object.freeze({
  [LIVE_ROW_ARM_NOT_JUDGED]: UNAVAILABLE_RETRY_CAUSE_SEQUENCE_NOT_JUDGED,
  [LIVE_ROW_ARM_ENDED]: UNAVAILABLE_RETRY_CAUSE_SEQUENCE_ENDED,
  [LIVE_ROW_ARM_COLLISION]: UNAVAILABLE_RETRY_CAUSE_COLLISION,
  [LIVE_ROW_ARM_LOST_RACE]: UNAVAILABLE_RETRY_CAUSE_LOST_RACE,
})

/**
 * The live-row sequence's production dependencies, bound to the shared entries, so `main()` and the recovery
 * harness compose the sequence identically:
 *   - each `get` through the shared own-row read (`readPersonaOwnRow`: a
 *     `provenance_conflict` note, a configured persona's own `pending` row
 *     with no launch start or an UNUSABLE NAME answer latches the persona);
 *   - each run as a bypassing run (`bypassingFindMissingSweep`) with the
 *     persona's key as its next-step `get`, read with `readFindMissingRow`;
 *   - each kill through the bounded retry over the deferred-report
 *     persona-kill binding (`retryPersonaKill`), whose between-try read is
 *     the shared own-row `status` read, with the sequence's keep-going check
 *     beside the server's and its wait between tries;
 *   - a kill's CONFLICT and UNUSABLE NAME through the latch's entries
 *     (`conflictAt`, `unusableNameAt`) with the state last read;
 *   - the alerts through the server's kill-failure alerts, with the
 *     request's context;
 *   - the latched query, P's `ad-config-malformed` flag, the G accessor
 *     (`adGraceMsInEffect`), the applied `resume_enabled`, the row
 *     comparison (`compareRowToPersona`) and the installed retired-key
 *     store's reading at step 6 (`retiredKeyReadingOf`), the sequence-launch entry
 *     (`launchForLiveRowSequence`) and the retry arm with the sequence's
 *     four causes (`UNAVAILABLE_RETRY_CAUSE_SEQUENCE_NOT_JUDGED`,
 *     `UNAVAILABLE_RETRY_CAUSE_SEQUENCE_ENDED`,
 *     `UNAVAILABLE_RETRY_CAUSE_COLLISION`,
 *     `UNAVAILABLE_RETRY_CAUSE_LOST_RACE`).
 * Every agent-director call goes through `withOutageDetection` inside those
 * entries. The builder reads nothing and starts nothing when called.
 */
export function buildLiveRowSequenceDeps(input: LiveRowSequenceDepsInput): LiveRowSequenceDeps {
  const applied = (key: string): { readonly persona: Persona; readonly config: PersonaConfig } | undefined => {
    const config = input.appliedConfig() ?? undefined
    const persona = config?.personas.find((p) => p.key === key)
    return config !== undefined && persona !== undefined && isSupportedPersona(persona) ? { persona, config } : undefined
  }
  return {
    clock: input.clock,
    log: input.log,
    isLatched: (key) => personaLatchedNow(key),
    isConfigMalformedRaised: (key) => getOutageFlags(key).has('ad-config-malformed'),
    graceMs: adGraceMsInEffect,
    readRow: (key, ref) => readSequenceRow(key, ref),
    runFindMissing: (key, instanceId, stateBefore) => runSequenceFindMissing(key, instanceId, stateBefore),
    killWithRetry: (key, options) =>
      retryPersonaKill(key, {
        tagUpgrade: options.tagUpgrade,
        rowReadLive: true,
        lastRead:
          options.lastReadState === LIVE_ROW_SEQUENCE_NO_ROW ? KILL_RETRY_SEED_NOT_LIVE_VALUE : killRetrySeedOfState(options.lastReadState),
        site: LIVE_ROW_SEQUENCE_SITE,
        ref: options.ref,
        clock: options.wait,
        keepGoing: options.keepGoing,
      }),
    latchOnKillOutcome: (key, outcome, lastRead, ref) =>
      latchOnKillOutcomeAt(key, outcome, LIVE_ROW_SEQUENCE_SITE, ref, latchRowStateOfSequenceRead(lastRead)),
    raiseKillAlert: (key, retried, context, ref, stopCause) =>
      raisePersonaKillFailureAlert(key, retried, LIVE_ROW_SEQUENCE_SITE, ref, context, input.killFailureAlerts, stopCause),
    raiseEscalationAlert: (key, context, ref) => raiseSequenceEscalationAlert(key, context, ref, input.killFailureAlerts),
    personaFacts: (key, row) => {
      const found = applied(key)
      if (found === undefined) return undefined
      const resumeEnabled = found.config.resume_enabled !== false
      // the store read at step 6, so a key recorded while the sequence ran never ends in a `resume`.
      const retired = retiredKeyReadingOf(key).recorded
      if (row === undefined) return { resumeEnabled, cwdMatches: true, configDirMatches: true, retired }
      // the final row's own `agent`, labels and cwd, and the applied persona
      // and running server settings the launch spawns with, in this one
      // synchronous turn (no read is added).
      const comparison = compareRowToPersona(
        { cwd: row.cwd, labels: row.labels, agent: row.agent },
        found.persona,
        spawnHomeDir(),
        undefined,
        _configDirFs,
        found.config,
      )
      const { startValuesDiffering } = comparison
      return {
        resumeEnabled,
        retired,
        // a `cwd` check that cannot be made now is no mismatch.
        cwdMatches: comparison.cwdMatches || comparison.cwdCheckDeferred,
        // an unresolvable directory gives no verdict; the launch's own check
        // holds it. A comparison that does not apply (the Agents differ) is
        // no verdict either: the Agent facts below decide first.
        configDirMatches: comparison.configDirResolved !== true || comparison.configDirMatches === true,
        // the row's provenance, decided before its Agent at step 6.
        ...(comparison.tagPrompt ? {} : { tagPromptMissing: true as const }),
        // absent when no Start Value differs, as with no row.
        ...(startValuesDiffering !== undefined && startValuesDiffering.length > 0 ? { startValuesDiffering } : {}),
        ...liveRowAgentFactsOf(comparison.agentComparison),
        ...(mcpUrlDiffers(comparison) ? { mcpUrlDiffers: true as const } : {}),
      }
    },
    launch: async (key, kind, lastRead, ref, stop, retiredAtStart, belowCapAtStart) => {
      const found = applied(key)
      if (found === undefined) {
        console.error(
          `${LIVE_ROW_SEQUENCE_LOG_PREFIX} ${ref}: step 6: the persona is not in the applied configuration — no launch`,
        )
        return { kind: LIVE_ROW_OUTCOME_NOT_LAUNCHED, reason: LIVE_ROW_NOT_LAUNCHED_NOT_APPLIED }
      }
      // the final row the decision read, for the reuse's success line only.
      const finalRow = lastRead.kind === LIVE_ROW_SEQUENCE_NO_ROW ? undefined : lastRead.row
      const result = await launchForLiveRowSequence(found.persona, found.config, {
        kind,
        lastRead: latchRowStateOfSequenceRead(lastRead),
        stop,
        retiredAtStart,
        belowCapAtStart,
        runningAgent: supportedRowAgentOf(finalRow?.agent),
        ...(finalRow === undefined ? {} : { rowAgent: compareRowAgent(finalRow.agent, found.persona.agent).kind }),
      })
      return result.action === LIVE_ROW_OUTCOME_NOT_LAUNCHED
        ? { kind: LIVE_ROW_OUTCOME_NOT_LAUNCHED, reason: result.reason }
        : { kind: LIVE_ROW_LAUNCH_ANSWER_LAUNCHED, result }
    },
    armRetry: (key, cause) => {
      if (!personaEligibleNow(key)) return
      try {
        input.retryArm.arm(key, { kind: LIVE_ROW_SEQUENCE_ARM_CAUSE_LABELS[cause] })
      } catch (err) {
        console.error(`${LIVE_ROW_SEQUENCE_LOG_PREFIX} persona=${key}: arming the retry timer failed: ${describeThrownValue(err)}`)
      }
    },
  }
}

/**
 * Step 6's Agent facts from the profiles' comparison of the final row's
 * Agent: `agentDiffers` with the validated names for an identifiable Row
 * Agent that differs (no name for an unsupported one), `agentUnreadable` for
 * one that names no Agent, none for a match. Pure.
 */
function liveRowAgentFactsOf(agentComparison: RowAgentComparison): Pick<LiveRowSequencePersonaFacts, 'agentDiffers' | 'agentUnreadable'> {
  switch (agentComparison.kind) {
    case ROW_AGENT_MATCH:
      return {}
    case ROW_AGENT_DIFFERENT:
      return { agentDiffers: { rowAgent: agentComparison.rowAgent, configuredAgent: agentComparison.configuredAgent } }
    case ROW_AGENT_UNREADABLE:
      return { agentUnreadable: true }
  }
}

/** The state a latch records for what the sequence last read. */
function latchRowStateOfSequenceRead(lastRead: LiveRowSequenceLastRead): LatchRowState {
  return lastRead.kind === LIVE_ROW_SEQUENCE_NO_ROW ? LATCH_ROW_STATE_NO_ROW : latchRowStateRead(lastRead.state)
}

/** One `get` of persona `key`'s row through the shared own-row read, as the sequence takes it. Never throws. */
async function readSequenceRow(key: string, ref: string): Promise<LiveRowSequenceRead> {
  const read = await readPersonaOwnRow(key, { site: LIVE_ROW_SEQUENCE_SITE, what: 'get', ref })
  if (read.kind === OWN_ROW_READ_SKIPPED) return { kind: LIVE_ROW_READ_SKIPPED }
  switch (read.kind) {
    case OWN_ROW_READ_ROW:
      // The row whole, so the sequence reads its launch start and session id.
      return read.latched ? { kind: LIVE_ROW_READ_LATCHED } : { kind: LIVE_ROW_READ_ROW, row: read.row }
    case OWN_ROW_READ_ABSENT:
      return { kind: LIVE_ROW_READ_ABSENT }
    case OWN_ROW_READ_LATCHED:
      return { kind: LIVE_ROW_READ_LATCHED }
    case OWN_ROW_READ_REFUSED:
      return { kind: LIVE_ROW_READ_REFUSED, error: read.error }
  }
}

/**
 * One bypassing run for persona `key` (`bypassingFindMissingSweep`, its key
 * as the next-step `get`), with where it put `instanceId`, last read
 * `stateBefore` (`readFindMissingRow`); or how it failed: refused by class
 * (`FIND_MISSING_REFUSED`), the persona latched (`FIND_MISSING_LATCHED`),
 * any other failure. Never throws.
 */
async function runSequenceFindMissing(key: string, instanceId: string, stateBefore: string): Promise<LiveRowSequenceRunPlacement> {
  return runPlacementOf(await bypassingFindMissingSweep(key, LIVE_ROW_SEQUENCE_SITE, key), instanceId, stateBefore)
}

/**
 * Where a bypassing run's `answer` put row `instanceId`, last read
 * `stateBefore` (`readFindMissingRow`), or how it failed: refused by class
 * (`FIND_MISSING_REFUSED`), the persona latched (`FIND_MISSING_LATCHED`), any
 * other failure. Pure; never throws.
 */
function runPlacementOf(answer: FindMissingSweepAnswer, instanceId: string, stateBefore: string): LiveRowSequenceRunPlacement {
  if (answer === FIND_MISSING_REFUSED) return LIVE_ROW_RUN_REFUSED
  if (answer === FIND_MISSING_LATCHED) return LIVE_ROW_RUN_LATCHED
  if (answer === undefined) return LIVE_ROW_RUN_FAILED
  switch (readFindMissingRow(answer, instanceId, stateBefore)) {
    case FIND_MISSING_ROW_MARKED_MISSING:
      return LIVE_ROW_RUN_MARKED_MISSING
    case FIND_MISSING_ROW_LEFT_LIVE:
      return LIVE_ROW_RUN_LEFT_LIVE
    case FIND_MISSING_ROW_NOT_JUDGED:
      return LIVE_ROW_RUN_NOT_JUDGED
    case FIND_MISSING_ROW_JUDGED_ALIVE:
      return LIVE_ROW_RUN_JUDGED_ALIVE
  }
}

/**
 * Step 5's kill-failure alert: the
 * ordinary version with no description, for persona `key`, with the
 * request's `context`, through `alerts` (the installed ones by default),
 * which route it and hold it once per episode. With no alerts installed, one
 * line instead. Never throws.
 */
function raiseSequenceEscalationAlert(
  key: string,
  context: KillFailureAlertContext,
  ref: string,
  alerts: KillFailureAlerts | undefined = killFailureAlerts,
): void {
  try {
    if (alerts === undefined) {
      console.error(
        `${LIVE_ROW_SEQUENCE_LOG_PREFIX} ${ref}: the kill-failure alert's ordinary version is not raised — no kill-failure alerts are installed`,
      )
      return
    }
    alerts.raise({ key, decision: { kind: KILL_RETRY_ALERT_ORDINARY }, latched: personaLatchedNow(key), context })
  } catch (err) {
    console.error(`${LIVE_ROW_SEQUENCE_LOG_PREFIX} ${ref}: raising the kill-failure alert failed: ${describeThrownValue(err)}`)
  }
}

// ---------------------------------------------------------------------------
// The old-life wait
// ---------------------------------------------------------------------------

/**
 * What `main()` gives the old-life wait: the retry
 * controller's arm (each waiting persona's timer; never the old key's), the
 * wait's clock and line sink, the applied configuration read at each call
 * (the waiting personas), and the alert sinks the persona teardown's are
 * given: the server's kill-failure alerts (over its one episodes instance;
 * absent, the installed ones) and the startup-errors recorder (absent,
 * `recordStartupError`); and the wait's unclassified-error episodes
 * (`createOldLifeWaitUnclassifiedErrors`), keyed by the held instance id.
 */
export interface OldLifeWaitBindings {
  readonly retryArm: UnavailableRetryTriggerSink
  readonly clock: NeverEarlyWaitClock
  readonly log: (line: string) => void
  readonly appliedConfig: () => PersonaConfig | null | undefined
  readonly killFailureAlerts?: KillFailureAlerts
  readonly recordStartupError?: (classLabel: string, entry: string) => void
  /**
   * The wait's unclassified-error episodes (
   * `createOldLifeWaitUnclassifiedErrors`): each round that keeps the hold
   * reports its first UNCLASSIFIED answer under the held instance id, and the
   * hold's end ends that episode. Absent: the answer is not reported, with
   * one line (`oldLifeWaitUnclassifiedNotReportedLine`).
   */
  readonly unclassifiedErrorEpisodes?: UnclassifiedErrorEpisodes
}

/**
 * The installed old-life wait bindings. Production installs them in `main()`
 * beside the live-row sequence registry, before the start pass. With none
 * installed (unit tests that install none) no wait starts
 * (`ensureOldLifeWait` answers `not-installed`), no persona is armed by a
 * wait, and the wait queries answer false.
 */
let oldLifeWaitBindings: OldLifeWaitBindings | undefined

/** Install the old-life wait's bindings (production: `main()`), or remove them with undefined. */
export function setOldLifeWaitBindings(bindings: OldLifeWaitBindings | undefined): void {
  oldLifeWaitBindings = bindings
}

/** Test-only seam: remove any installed old-life wait bindings. */
export function _resetOldLifeWaitBindings(): void {
  oldLifeWaitBindings = undefined
}

/** What `createOldLifeWaitUnclassifiedErrors` is given. */
export interface OldLifeWaitUnclassifiedErrorsDeps {
  /** Receives the episodes' `[slack]` lines (the server log). */
  readonly log: (line: string) => void
  /** The alert threshold in effect, in milliseconds (production: `adAlertThresholdMsInEffect`), read at each check. */
  readonly alertThresholdMs: () => number
  /** The startup-errors recorder the alert's log-only route writes through (production: `recordStartupError`). */
  readonly recordStartupError: (classLabel: string, entry: string) => void
  /** The episodes' clock; `SYSTEM_PERSONA_CONNECTION_CLOCK` by default. */
  readonly clock?: PersonaEpisodesClock
}

/** The old-life wait's unclassified-error episodes, with the close of the episodes instance they are held in (shutdown). */
export interface OldLifeWaitUnclassifiedErrors extends UnclassifiedErrorEpisodes {
  /** End every episode silently and refuse every later one (the server's shutdown). */
  close(): void
}

/** Why the old-life wait's unclassified-error alert takes the log-only route, in its episodes' line. */
export const OLD_LIFE_WAIT_UNCLASSIFIED_WORDING = 'the row is an old life the server is ending'

/**
 * The old-life wait's unclassified-error episodes: the unclassified-error episodes (`createUnclassifiedErrorEpisodes`)
 * over an episodes instance of their own, so an episode keyed by a held
 * instance id never shares a persona's own, nor a persona's teardown window.
 * Their lines name the key as `instanceId=<id>` and say the row is an old
 * life the server is ending ({@link OLD_LIFE_WAIT_UNCLASSIFIED_WORDING}),
 * even for a configured persona's own old row. Every key is taken as not
 * configured, so the one alert per episode always takes the log-only route: one `persona-unclassified-error` entry through
 * `deps.recordStartupError` (which writes the server-log line too), its text
 * the wait's reference and the unescaped alert
 * (`oldLifeWaitUnclassifiedEntryText`); nothing reaches Slack. No retry
 * timer's stop, latch, cap or teardown ends an episode: only the hold's end
 * (`onOldLifeHoldEnd`) and `close`. Nothing is read, posted or logged at
 * creation.
 */
export function createOldLifeWaitUnclassifiedErrors(deps: OldLifeWaitUnclassifiedErrorsDeps): OldLifeWaitUnclassifiedErrors {
  const episodes = createPersonaEpisodes({
    // Not reached: every key takes the log-only route and no teardown window opens here.
    sink: (instanceId) => {
      deps.log(`${OLD_LIFE_WAIT_LOG_PREFIX} instanceId=${renderLogMessageText(instanceId)}: an unclassified-error notice reached no destination — the wait's alerts are log-only`)
    },
    log: deps.log,
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
  })
  const errors = createUnclassifiedErrorEpisodes({
    episodes,
    log: deps.log,
    alertThresholdMs: deps.alertThresholdMs,
    ref: (instanceId) => `instanceId=${renderLogMessageText(instanceId)}`,
    notConfiguredWording: OLD_LIFE_WAIT_UNCLASSIFIED_WORDING,
    isConfigured: () => false,
    logOnly: (instanceId, text) => deps.recordStartupError(PERSONA_UNCLASSIFIED_ERROR_LABEL, oldLifeWaitUnclassifiedEntryText(instanceId, text)),
  })
  return {
    report: (key, error, classification) => errors.report(key, error, classification),
    end: (key, reason) => errors.end(key, reason),
    retryStopped: (key, stopReason) => errors.retryStopped(key, stopReason),
    isOpen: (key) => errors.isOpen(key),
    close: () => episodes.close(),
  }
}

/**
 * The `persona-unclassified-error` entry text of an old-life wait's
 * unclassified-error alert on held row `instanceId`: `<ref>: <text>`, `<ref>` the wait's reference
 * (`oldLifeWaitRef`) over the installed hold's old key, the instance id
 * standing in when no hold is on it. Never throws.
 */
export function oldLifeWaitUnclassifiedEntryText(instanceId: string, text: string): string {
  let oldKey = instanceId
  try {
    oldKey = oldLifeHolds?.holdOf(instanceId)?.oldKey ?? instanceId
  } catch {
    /* not reached (the hold set never throws) */
  }
  return `${oldLifeWaitRef(instanceId, oldKey)}: ${text}`
}

/**
 * The line of an UNCLASSIFIED answer a wait's round met when no
 * unclassified-error episodes are installed:
 *
 * [slack] old-life-wait: <ref>: no unclassified-error episodes are installed — the UNCLASSIFIED answer is not reported
 *
 * Pure.
 */
export function oldLifeWaitUnclassifiedNotReportedLine(ref: string): string {
  return `${OLD_LIFE_WAIT_LOG_PREFIX} ${ref}: no unclassified-error episodes are installed — the UNCLASSIFIED answer is not reported`
}

/** One old-life wait's old row: its instance id and the old key (the hold's, `oldLifeKeyOf`; the instance id when it stands in). */
export interface OldLifeWaitTarget {
  readonly instanceId: string
  readonly oldKey: string
}

/**
 * Whether the wait's old row is a configured persona's own row
 * (`cscb_<key>` of a key the installed configured-persona query counts): a
 * row the start sweep swept for its `cwd`. Its `get`s and between-try reads
 * are then the shared own-row reads, so and row rules
 * apply. Never throws.
 */
function isConfiguredOwnRow(target: OldLifeWaitTarget): boolean {
  return target.oldKey !== target.instanceId && personaInstanceId(target.oldKey) === target.instanceId && configuredReadingOf(target.oldKey).configured
}

/**
 * The wrapper options of every call the wait makes itself: arm nothing for the old key (no retry timer, no
 * `tmux-unresponsive` condition, no unclassified episode), and raise an
 * ENVIRONMENT or CONFIG outage under the old key only for a configured
 * persona's own row; the waiting personas' outages are raised by
 * `noteOldLifeWaitAnswer`.
 */
function oldLifeWaitCallOptions(target: OldLifeWaitTarget): OutageDetectionOptions {
  return { oldLife: true, armsNothing: { personaConfigured: () => isConfiguredOwnRow(target) } }
}

/** What one round of a wait met, as its dependencies record it (`OldLifeWaitAnswers`, `src/old-life-wait.ts`). */
export interface OldLifeWaitRecord {
  readonly refusals: OldLifeWaitRefusal[]
  unclassified?: unknown
  lastKill?: KillRetryResult
  /** The class of the last answer that failed a `get` or a `find-missing` run; absent until one fails. */
  failedCallClass?: string
  /** The old row's tmux session as a `get` read it, for the kill-failure alert's text; absent until read. */
  session?: string
}

/** A new, empty record for one wait round. */
export function createOldLifeWaitRecord(): OldLifeWaitRecord {
  return { refusals: [] }
}

/**
 * Whether the installed bindings' configuration shows `key` outside the
 * applied set: no applied configuration, or none of its
 * personas has the key. False with no bindings installed or when the read
 * throws, so a key is never taken as removed on a reading that could not
 * be made. Never throws.
 */
function isKnownUnapplied(key: string, bindings: OldLifeWaitBindings | undefined = oldLifeWaitBindings): boolean {
  if (bindings === undefined) return false
  try {
    const config = bindings.appliedConfig()
    return config === null || config === undefined || !config.personas.some((p) => p.key === key)
  } catch {
    return false
  }
}

/** The applied persona with key `key` (the installed bindings' configuration), or undefined. Never throws. */
function oldLifeAppliedPersona(key: string, bindings: OldLifeWaitBindings | undefined = oldLifeWaitBindings): Persona | undefined {
  try {
    return bindings?.appliedConfig()?.personas.filter(isSupportedPersona).find((p) => p.key === key)
  } catch {
    return undefined
  }
}

/**
 * The applied personas waiting on the hold on `instanceId`: each persona of the applied configuration whose working
 * directory is the held directory, or whose own `cscb_<key>` is the held
 * row (the hold set's waits-on query). None with no hold set or no bindings
 * installed. Never throws.
 */
export function oldLifeWaitingPersonas(instanceId: string, bindings: OldLifeWaitBindings | undefined = oldLifeWaitBindings): Persona[] {
  const holds = oldLifeHolds
  if (holds === undefined) return []
  try {
    const personas = bindings?.appliedConfig()?.personas.filter(isSupportedPersona) ?? []
    return personas.filter((p) => holds.holdsWaitedOnBy(p).some((hold) => hold.instanceId === instanceId))
  } catch (err) {
    console.error(`${OLD_LIFE_WAIT_LOG_PREFIX} the waiting personas of instanceId=${instanceId} could not be read: ${describeThrownValue(err)} — none`)
    return []
  }
}

/**
 * One answer an old-life wait's call met, by class
 * through `src/ad-error-class.ts`: a CONFLICT or an UNUSABLE NAME
 * answer is recorded for its `persona-teardown-notice` entry and latches no
 * one; an ENVIRONMENT answer raises `tmux-unavailable`, and a CONFIG answer
 * `ad-config-malformed`, for each persona waiting on the hold (design A3; the
 * calling agent's reading of the contract for ENVIRONMENT); the first
 * UNCLASSIFIED answer is recorded for the end handler's report to the old
 * row's unclassified-error episode. The class of an answer that failed a
 * `get` or a `find-missing` run is recorded too (`failedCallClass`), so the
 * round's end line names it. `errorClass` is the class the caller decided (a
 * kill outcome's), else the classifier's. Never throws.
 */
function noteOldLifeWaitAnswer(
  target: OldLifeWaitTarget,
  record: OldLifeWaitRecord,
  err: unknown,
  at: OldLifeWaitRefusalAt,
  errorClass: string = classifyAdError(err).errorClass,
): void {
  try {
    if (at === OLD_LIFE_WAIT_AT_GET || at === OLD_LIFE_WAIT_AT_FIND_MISSING) record.failedCallClass = errorClass
    if (errorClass === AD_ERROR_CLASS_CONFLICT || errorClass === AD_ERROR_CLASS_UNUSABLE_NAME) {
      record.refusals.push({ at, errorClass, error: err })
      return
    }
    if (errorClass === AD_ERROR_CLASS_ENVIRONMENT || errorClass === AD_ERROR_CLASS_CONFIG) {
      for (const persona of oldLifeWaitingPersonas(target.instanceId)) {
        try {
          if (errorClass === AD_ERROR_CLASS_ENVIRONMENT) raiseTmuxUnavailable(persona.key, err)
          else raiseAdConfigMalformed(persona.key, err)
        } catch (raiseErr) {
          console.error(`${OLD_LIFE_WAIT_LOG_PREFIX} raising the outage for persona=${persona.key} failed: ${describeThrownValue(raiseErr)}`)
        }
      }
      return
    }
    if (errorClass === AD_ERROR_CLASS_UNCLASSIFIED && record.unclassified === undefined) record.unclassified = err
  } catch {
    /* recording an answer never changes the call's own outcome */
  }
}

/**
 * A call the wait made itself succeeded:
 * agent-director read its store, so the `ad-config-malformed` outage is
 * cleared for each persona waiting on the hold, through the outage state's
 * clear (`clearOutageFlag`), as a persona's own successful call clears it;
 * an outage not raised is left as it is. `tmux-unavailable` is not cleared
 * here: its clear stops the persona's retry timer (the condition-end entry),
 * which would drop the held-for-old-life arm the wait relies on. Never
 * throws.
 */
function clearOldLifeWaitConfigOutage(target: OldLifeWaitTarget): void {
  try {
    for (const persona of oldLifeWaitingPersonas(target.instanceId)) {
      try {
        if (getOutageFlags(persona.key).has('ad-config-malformed')) clearOutageFlag(persona.key, 'ad-config-malformed')
      } catch (clearErr) {
        console.error(`${OLD_LIFE_WAIT_LOG_PREFIX} clearing the outage for persona=${persona.key} failed: ${describeThrownValue(clearErr)}`)
      }
    }
  } catch {
    /* a clear never changes the call's own outcome */
  }
}

/** What the wait's dependency builder is given (`buildOldLifeWaitDeps`). */
export interface OldLifeWaitDepsInput {
  /** The old row. */
  readonly target: OldLifeWaitTarget
  /** Where the round records what its calls met (`createOldLifeWaitRecord`). */
  readonly record: OldLifeWaitRecord
  /** The wait's clock: its waits, pauses and its kills' waits between tries. */
  readonly clock: NeverEarlyWaitClock
  /** Where the sequence's own lines go. */
  readonly log: (line: string) => void
  /** The server's kill-failure alerts; absent: the installed ones (`setKillFailureAlerts`). */
  readonly killFailureAlerts?: KillFailureAlerts
}

/** The stop cause a wait's kill names when a shutdown stopped its tries. */
export const OLD_LIFE_WAIT_STOP_CAUSE_SHUTDOWN = 'its old-life wait was stopped: the server is shutting down'

/** The stop cause a wait's kill names when the teardown of the last persona waiting on its hold stopped its tries. */
export const OLD_LIFE_WAIT_STOP_CAUSE_TEARDOWN = 'its old-life wait was stopped: the last persona waiting on its hold was torn down'

/**
 * The stop cause a wait's kill names when the latch of the configured persona
 * whose own row the wait is on stopped its tries.
 */
export const OLD_LIFE_WAIT_STOP_CAUSE_LATCHED = 'its old-life wait was stopped: the persona whose own row it is latched'

/** The stop cause a wait's kill names when the sequence names no stop cause it knows. */
export const OLD_LIFE_WAIT_STOP_CAUSE_UNKNOWN = 'its old-life wait was stopped'

/**
 * The stop cause of a wait's kill for the sequence's stop cause `given`
 * (`liveRowStopCauseText`): a shutdown, the last waiter's teardown or the
 * own-row persona's latch; any other cause, or none, the neutral
 * `OLD_LIFE_WAIT_STOP_CAUSE_UNKNOWN`. Pure.
 */
function oldLifeWaitStopCause(given: string | undefined): string {
  if (given === liveRowStopCauseText(LIVE_ROW_STOP_SHUTDOWN)) return OLD_LIFE_WAIT_STOP_CAUSE_SHUTDOWN
  if (given === liveRowStopCauseText(LIVE_ROW_STOP_TEARDOWN)) return OLD_LIFE_WAIT_STOP_CAUSE_TEARDOWN
  if (given === liveRowStopCauseText(LIVE_ROW_STOP_LATCHED)) return OLD_LIFE_WAIT_STOP_CAUSE_LATCHED
  return OLD_LIFE_WAIT_STOP_CAUSE_UNKNOWN
}

/**
 * The tmux session the wait's kill-failure alert names: the one a `get` of the row read; else the one the start sweep's
 * listing named when it began or kept the hold (`noteOldLifeHoldSession`);
 * else the old key's `slack_bot_<key>` for its own `cscb_<key>` row; else
 * none (empty), which the alert builders render as `"unknown"`. An instance
 * id is never named as a session.
 */
function oldLifeWaitSession(target: OldLifeWaitTarget, record: OldLifeWaitRecord): string {
  if (record.session !== undefined) return record.session
  const listed = oldLifeSessionNames.get(target.instanceId)
  if (listed !== undefined) return listed
  return target.oldKey !== target.instanceId ? personaTmuxSessionName(target.oldKey) : ''
}

/** The line head of the wait's kill tries, reads and alerts. */
const OLD_LIFE_WAIT_KILL_LOG_PREFIX = `[slack] ${OLD_LIFE_WAIT_SITE}`

/**
 * The old-life wait's dependencies for one old row (
 * steps 1 to 5 with no launch): the live-row sequence's dependency interface
 * (`LiveRowSequenceDeps`) bound to `input.target`'s instance id, so the
 * sequence's no-launch form runs on it. Every call is reported under the old
 * key (or the instance id standing in for it):
 *   - the `get`s: for a configured persona's own row, the shared own-row read
 * (`readPersonaOwnRow`), its UNUSABLE NAME answer routed
 * (no latch); for any other id, one plain `get` that applies
 *     no row-read rule. Every answer reaches the old-life read entry
 *     (`noteOldLifeRowRead`), so a read of `ended` or `missing`, or no row,
 *     ends the hold;
 *   - the runs: the bypassing entry (`bypassingFindMissingSweep`),
 *     with the old key's next-step `get` only for a configured persona's own
 *     row; a run's `ids` end the hold through the run's own read entry;
 *   - each kill: the checked kill of the instance id inside the bounded retry
 *     (`runKillRetry`) in the deferred-report form: its tries and its
 *     between-try `status` reads arm nothing; the read is the shared own-row
 *     `status` step for a configured persona's own row (its UNUSABLE NAME
 *     answer latching nothing) and a plain `status` otherwise; its
 *     keep-going check is the sequence's stop and the latch query below, so
 *     a shutdown, the last waiter's teardown or the own-row persona's latch
 *     stops it, never a persona not up nor any other persona's latch (AC
 *     64), each stop naming its own cause (`oldLifeWaitStopCause`); and its hold-end query ends the tries as a success when the hold
 *     ends between tries or during a try whose UNAVAILABLE outcome would
 *     stand, or the sequence was stopped for the hold's end, even with a new
 * hold begun on the id since (option A); a kill of the old key's
 *     own `cscb_<key>` row holds that persona's resumed launch out of the
 * resumed-launch rule while it runs (`withResumeHeldForOwnKill`);
 *   - the launch start: the sequence's own reader (`src/pending-row.ts`), so
 *     a `pending` row with no launch start under a key no configured persona
 * uses gets no wait for G and latches nothing;
 *   - the alerts: the kill-failure alerts with the context `old-life wait`,
 *     always on the not-configured, log-only route (a server-log line and a
 *     `persona-kill-failed` or `persona-kill-survivor` entry), naming the old
 *     row's instance id and session (`oldLifeWaitSession`); a kill whose
 *     tries a shutdown or the last waiter's teardown stopped writes its one
 *     line and the old key's `persona-kill-failed` entry with no alert text,
 *     and one whose tries the own-row persona's latch stopped writes the
 *     line only;
 *   - the latch query (`isLatched`): for a configured persona's own row, that
 *     persona's latch, so no kill or call is made for its row while it is
 * latched; for any other id, never;
 *   - no latching (`latchOnKillOutcome` latches nothing), no launch and no
 *     retry arm: the no-launch form never reaches them, and the waiting
 *     personas are armed by the end handler.
 * Each answer is recorded in `input.record` (`noteOldLifeWaitAnswer`): a
 * CONFLICT or UNUSABLE NAME answer for its notice, ENVIRONMENT and CONFIG
 * raising their outage for each waiting persona, the first UNCLASSIFIED
 * answer, and the last kill's result. Each call that succeeds clears the
 * waiting personas' `ad-config-malformed` outage
 * (`clearOldLifeWaitConfigOutage`). No new `getClient()` site: every call
 * goes through `withOutageDetection` or the shared reads. The builder reads
 * nothing and starts nothing when called.
 */
export function buildOldLifeWaitDeps(input: OldLifeWaitDepsInput): LiveRowSequenceDeps {
  const { target, record } = input
  const { instanceId, oldKey } = target
  return {
    clock: input.clock,
    log: input.log,
    // a configured persona's own row is never
    // killed or called while that persona is latched. Any other latch never
    // stops the wait.
    isLatched: () => isConfiguredOwnRow(target) && personaLatchedNow(oldKey),
    isConfigMalformedRaised: () =>
      getOutageFlags(oldKey).has('ad-config-malformed') ||
      oldLifeWaitingPersonas(instanceId).some((p) => getOutageFlags(p.key).has('ad-config-malformed')),
    graceMs: adGraceMsInEffect,
    readRow: (_key, ref) => readOldLifeRow(target, record, ref),
    runFindMissing: async (_key, runInstanceId, stateBefore) => {
      const answer = await bypassingFindMissingSweep(oldKey, OLD_LIFE_WAIT_SITE, isConfiguredOwnRow(target) ? oldKey : undefined, {
        oldLifeInstanceId: instanceId,
        outage: oldLifeWaitCallOptions(target),
        onFailure: (err) => noteOldLifeWaitAnswer(target, record, err, OLD_LIFE_WAIT_AT_FIND_MISSING),
      })
      // A completed run (its next-step `get` included) read agent-director's store.
      if (answer !== undefined && answer !== FIND_MISSING_REFUSED && answer !== FIND_MISSING_LATCHED) clearOldLifeWaitConfigOutage(target)
      return runPlacementOf(answer, runInstanceId, stateBefore)
    },
    killWithRetry: async (_key, options) => {
      const seed =
        options.lastReadState === LIVE_ROW_SEQUENCE_NO_ROW
          ? KILL_RETRY_SEED_NOT_LIVE_VALUE
          : options.lastReadState === OLD_LIFE_WAIT_SEED_LIVE_UNREAD
            ? KILL_RETRY_SEED_LIVE_UNREAD
            : killRetrySeedOfState(options.lastReadState)
      const call = adKillCall(killRetrySeedIsLive(seed))
      const retry = (): Promise<KillRetryResult> =>
        runKillRetry({
          instanceId,
          kill: () => tryOldLifeKill(target, record, call),
          read: () => readOldLifeKillRow(target, record, options.ref),
          wait: options.wait,
          lastRead: seed,
          keepGoing: options.keepGoing,
          // (option A): the hold's end ends the tries as a
          // success, a stop for it included when a new hold has begun on the id.
          holdEnded: () => options.stoppedForHoldEnd?.() === true || oldLifeHoldEnded(instanceId),
          log: (line) => console.error(line),
          logPrefix: `${OLD_LIFE_WAIT_KILL_LOG_PREFIX} for ${options.ref}`,
        })
      // CSCB's own kill of a persona's own row is no failed resume of it.
      const result = personaInstanceId(oldKey) === instanceId ? await withResumeHeldForOwnKill(oldKey, retry) : await retry()
      record.lastKill = result
      return result
    },
    latchOnKillOutcome: async () => false,
    raiseKillAlert: (_key, retried, _context, ref, stopCause) =>
      raiseOldLifeWaitKillAlert(target, record, retried, ref, stopCause, input.killFailureAlerts),
    raiseEscalationAlert: (_key, _context, ref) => raiseOldLifeWaitEscalationAlert(target, record, ref, input.killFailureAlerts),
    personaFacts: () => undefined,
    launch: async (_key, _kind, _lastRead, ref) => {
      // Not reached: the no-launch form never reaches step 6's launch.
      console.error(`${OLD_LIFE_WAIT_LOG_PREFIX} ${ref}: the old-life wait never launches its old key — no launch`)
      return { kind: LIVE_ROW_OUTCOME_NOT_LAUNCHED, reason: LIVE_ROW_NOT_LAUNCHED_NOT_APPLIED }
    },
    armRetry: () => {
      /* no retry timer is armed for the old key */
    },
  }
}

/**
 * Whether the hold on `instanceId` has ended (the wait's kill's hold-end
 * query): no hold on it in the installed hold set.
 * With no hold set installed, never. Never throws.
 */
function oldLifeHoldEnded(instanceId: string): boolean {
  const holds = oldLifeHolds
  if (holds === undefined) return false
  try {
    return holds.holdOf(instanceId) === undefined
  } catch {
    return false
  }
}

/**
 * One try of a wait's kill: one checked kill of the
 * old row's instance id through `withOutageDetection` under the old key,
 * arming nothing (`oldLifeWaitCallOptions`), with the `ErrInvalidFlags`
 * re-check (`recheckKillOnInvalidFlags`). A non-success's class is recorded
 * (`noteOldLifeWaitAnswer`); an UNAVAILABLE one is the bounded retry's.
 * Never throws.
 */
async function tryOldLifeKill(target: OldLifeWaitTarget, record: OldLifeWaitRecord, call: AdKillCall): Promise<KillOutcome> {
  const outcome = await recheckKillOnInvalidFlags(
    await checkedKill(target.instanceId, async (params) => {
      const answer = await withOutageDetection(target.oldKey, undefined, call, (client) => client.kill(params), oldLifeWaitCallOptions(target))
      clearOldLifeWaitConfigOutage(target)
      return answer
    }),
  )
  if (outcome.kind === KILL_OUTCOME_NOT_KILLED && outcome.errorClass !== AD_ERROR_CLASS_UNAVAILABLE && !killOutcomeStopsServer(outcome)) {
    noteOldLifeWaitAnswer(target, record, outcome.error, OLD_LIFE_WAIT_AT_KILL, outcome.errorClass)
  }
  return outcome
}

/** Who reads, in the own-row lines of an old-life wait's `get`s of a configured persona's own row. */
const OLD_LIFE_WAIT_GET_WHAT = 'get'

/** Who reads, in the own-row lines of an old-life wait's kill's between-try `status` reads. */
const OLD_LIFE_WAIT_STATUS_WHAT = 'status read between kill tries'

/** The tmux session a `get` row names, when it is a non-empty string. */
function rowSessionName(row: unknown): string | undefined {
  try {
    const session = (row as { tmux_session_name?: unknown }).tmux_session_name
    return typeof session === 'string' && session !== '' ? session : undefined
  } catch {
    return undefined
  }
}

/**
 * One `get` of the wait's old row, as the sequence takes it.
 * A configured persona's own row: the shared own-row read
 * (`readPersonaOwnRow`), its UNUSABLE NAME answer routed (no
 * latch; a failed read). Any other id: one plain `get` under the old key,
 * arming nothing, that applies no row-read rule, its answer given to the
 * old-life read entry (`noteOldLifeRowRead`). A failed read's class is
 * recorded (`noteOldLifeWaitAnswer`). Never throws.
 */
async function readOldLifeRow(target: OldLifeWaitTarget, record: OldLifeWaitRecord, ref: string): Promise<LiveRowSequenceRead> {
  const { instanceId, oldKey } = target
  if (isConfiguredOwnRow(target) && personaEligibleNow(oldKey)) {
    const read = await readPersonaOwnRow(oldKey, {
      site: OLD_LIFE_WAIT_SITE,
      what: OLD_LIFE_WAIT_GET_WHAT,
      ref,
      unusableNameRoutedIn: OLD_LIFE_WAIT_ROUTED_CONTEXT,
      oldLife: true,
    })
    switch (read.kind) {
      case OWN_ROW_READ_SKIPPED:
        // Ordinary old-life retirement remains authorized after a service refusal.
        // Continue through the existing old-life read, without own-row service effects.
        break
      case OWN_ROW_READ_ROW:
        record.session = rowSessionName(read.row) ?? record.session
        clearOldLifeWaitConfigOutage(target)
        return read.latched ? { kind: LIVE_ROW_READ_LATCHED } : { kind: LIVE_ROW_READ_ROW, row: read.row }
      case OWN_ROW_READ_ABSENT:
        return { kind: LIVE_ROW_READ_ABSENT }
      case OWN_ROW_READ_LATCHED:
        return { kind: LIVE_ROW_READ_LATCHED }
      case OWN_ROW_READ_REFUSED:
        noteOldLifeWaitAnswer(target, record, read.error, OLD_LIFE_WAIT_AT_GET)
        return { kind: LIVE_ROW_READ_REFUSED, error: read.error }
    }
  }
  try {
    const row = await withOutageDetection(oldKey, undefined, 'get', (client) => client.get({ instance_id: instanceId }), oldLifeWaitCallOptions(target))
    clearOldLifeWaitConfigOutage(target)
    record.session = rowSessionName(row) ?? record.session
    // a row read `ended` or `missing` ends the hold; a live one's `cwd` becomes the held directory.
    noteOldLifeRowRead(instanceId, { kind: OLD_LIFE_ROW_READ_STATE, state: row.state, cwd: row.cwd }, `${OLD_LIFE_WAIT_SITE}: ${OLD_LIFE_WAIT_GET_WHAT}`)
    return { kind: LIVE_ROW_READ_ROW, row }
  } catch (err) {
    if (isAdErrorInstance(err, ErrSpawnNotFound)) {
      noteOldLifeRowRead(instanceId, { kind: OLD_LIFE_ROW_READ_NO_ROW }, `${OLD_LIFE_WAIT_SITE}: ${OLD_LIFE_WAIT_GET_WHAT}`)
      return { kind: LIVE_ROW_READ_ABSENT }
    }
    noteOldLifeWaitAnswer(target, record, err, OLD_LIFE_WAIT_AT_GET)
    return { kind: LIVE_ROW_READ_REFUSED, error: err }
  }
}

/**
 * One `status` read of the wait's old row between its kill's tries, through `withOutageDetection` under the old key arming
 * nothing. A configured persona's own row: the own-row `status` step
 * (`applyOwnRowStatusStep`: the episode end, the old-life read entry, the
 * entry clear and latch of its own `pending` row with no launch
 * start), but an UNUSABLE NAME answer is routed and latches
 * nothing (one line). Any other id: the answer goes to the old-life read
 * entry only. A failed read's class is recorded (`noteOldLifeWaitAnswer`).
 * Never throws.
 */
async function readOldLifeKillRow(target: OldLifeWaitTarget, record: OldLifeWaitRecord, ref: string): Promise<KillRetryRead> {
  const { instanceId, oldKey } = target
  const own = isConfiguredOwnRow(target) && personaEligibleNow(oldKey)
  const inputHoldBeforeRead = own ? submissionInputServices?.holds.get(oldKey) : undefined
  const at: OwnRowReadSite = { site: OLD_LIFE_WAIT_SITE, what: OLD_LIFE_WAIT_STATUS_WHAT, ref }
  let result: StatusResult
  try {
    result = await withOutageDetection(oldKey, undefined, 'status', (client) => client.status({ instance_id: instanceId }), oldLifeWaitCallOptions(target))
    clearOldLifeWaitConfigOutage(target)
  } catch (err) {
    if (isAdErrorInstance(err, ErrSpawnNotFound)) {
      if (own && personaEligibleNow(oldKey)) applyOwnRowStatusStep(oldKey, { thrown: err }, at)
      else noteOldLifeRowRead(instanceId, { kind: OLD_LIFE_ROW_READ_NO_ROW }, oldLifeReadName(at))
      return { kind: KILL_RETRY_READ_NO_ROW }
    }
    if (own && personaEligibleNow(oldKey) && isUnusableNameError(err)) {
      // met in an old-life wait, routed, so nothing latches.
      logUnusableNameRouted(oldKey, at, OLD_LIFE_WAIT_ROUTED_CONTEXT, err)
    } else if (own && personaEligibleNow(oldKey)) {
      applyOwnRowStatusStep(oldKey, { thrown: err }, at)
    }
    noteOldLifeWaitAnswer(target, record, err, OLD_LIFE_WAIT_AT_STATUS_READ)
    return { kind: KILL_RETRY_READ_FAILED, error: err }
  }
  if (own && personaEligibleNow(oldKey)) {
    if (applyOwnRowStatusStep(oldKey, { result }, at, inputHoldBeforeRead)) return { kind: KILL_RETRY_READ_LATCHED }
    return { kind: KILL_RETRY_READ_STATE, state: result.state }
  }
  noteOldLifeRowRead(instanceId, { kind: OLD_LIFE_ROW_READ_STATE, state: result.state }, oldLifeReadName(at))
  return { kind: KILL_RETRY_READ_STATE, state: result.state }
}

/**
 * Raise the kill-failure alert a wait's kill decided: through the kill-failure alerts (`alerts`, the
 * installed ones by default) with the context `old-life wait`, which always
 * takes the not-configured, log-only route (a server-log line and a
 * `persona-kill-failed` or `persona-kill-survivor` entry, nothing to Slack),
 * naming the old row's instance id and its session; the entry names the
 * wait's reference (`oldLifeWaitRef`: `persona=<old key>` for a
 * `cscb_<old key>` row, `instanceId=<id>` for an id standing in), as the
 * wait's other entries do. A kill whose tries a stop ended (a shutdown,
 * or the last waiter's teardown) raises neither version: one
 * line quoting the latest survivor-naming description and the same
 * reference's `persona-kill-failed` entry with no alert text, whatever the decision (an
 * ordinary decision with no description when the tries decided none), with
 * the wait's stop cause (`oldLifeWaitStopCause`). A kill whose tries the
 * latch of the configured persona whose own row the wait is on stopped is
 * that persona's stop: the same line, with the latch's cause
 * (`OLD_LIFE_WAIT_STOP_CAUSE_LATCHED`), and no entry (a configured
 * persona's stop writes the log line only). A survivor version after the
 * hold's end is raised as for any success. With no alerts installed, one
 * line instead. Never throws.
 */
function raiseOldLifeWaitKillAlert(
  target: OldLifeWaitTarget,
  record: OldLifeWaitRecord,
  retried: KillRetryResult,
  ref: string,
  stopCause: string | undefined,
  alerts: KillFailureAlerts | undefined = killFailureAlerts,
): void {
  try {
    const stopsServer = killOutcomeStopsServer(retried.outcome)
    const stopped = stopsServer || retried.end === KILL_RETRY_END_STOPPED
    if (!stopped && retried.alert.kind === KILL_RETRY_ALERT_NONE) return
    const decision: KillRetryAlert = stopped && retried.alert.kind === KILL_RETRY_ALERT_NONE ? { kind: KILL_RETRY_ALERT_ORDINARY } : retried.alert
    if (alerts === undefined) {
      console.error(
        `${OLD_LIFE_WAIT_LOG_PREFIX} ${ref}: the kill-failure alert's ${decision.kind} version is not raised — no kill-failure alerts are installed; ${describeKillFailureDescriptions(decision)}`,
      )
      return
    }
    const { outcome } = retried
    const cause = stopsServer ? PERSONA_KILL_STOP_CAUSE_RECHECK : oldLifeWaitStopCause(stopCause)
    // a configured persona's stop writes the log line only: the
    // latch of the configured persona whose own row the wait is on.
    const lineOnly = cause === OLD_LIFE_WAIT_STOP_CAUSE_LATCHED && isConfiguredOwnRow(target)
    const stop = stopped
      ? {
          stopped: true,
          lastOutcomeClass: outcome.kind === KILL_OUTCOME_NOT_KILLED ? outcome.errorClass : outcome.kind,
          stopCause: cause,
          ...(lineOnly ? { lineOnly: true } : {}),
        }
      : {}
    alerts.raise({
      key: target.oldKey,
      decision,
      latched: false,
      context: KILL_FAILURE_CONTEXT_OLD_LIFE_WAIT,
      session: oldLifeWaitSession(target, record),
      instanceId: target.instanceId,
      ref: oldLifeWaitRef(target.instanceId, target.oldKey),
      ...stop,
    })
  } catch (err) {
    console.error(`${OLD_LIFE_WAIT_LOG_PREFIX} ${ref}: raising the kill-failure alert failed: ${describeThrownValue(err)}`)
  }
}

/**
 * Step 5's kill-failure alert in a wait: the ordinary version with no description, context `old-life
 * wait`, on the not-configured, log-only route, naming the old row's
 * instance id and session, its entry the wait's reference
 * (`oldLifeWaitRef`). With no alerts installed, one line instead.
 * Never throws.
 */
function raiseOldLifeWaitEscalationAlert(
  target: OldLifeWaitTarget,
  record: OldLifeWaitRecord,
  ref: string,
  alerts: KillFailureAlerts | undefined = killFailureAlerts,
): void {
  try {
    if (alerts === undefined) {
      console.error(
        `${OLD_LIFE_WAIT_LOG_PREFIX} ${ref}: the kill-failure alert's ordinary version is not raised — no kill-failure alerts are installed`,
      )
      return
    }
    alerts.raise({
      key: target.oldKey,
      decision: { kind: KILL_RETRY_ALERT_ORDINARY },
      latched: false,
      context: KILL_FAILURE_CONTEXT_OLD_LIFE_WAIT,
      session: oldLifeWaitSession(target, record),
      instanceId: target.instanceId,
      ref: oldLifeWaitRef(target.instanceId, target.oldKey),
    })
  } catch (err) {
    console.error(`${OLD_LIFE_WAIT_LOG_PREFIX} ${ref}: raising the kill-failure alert failed: ${describeThrownValue(err)}`)
  }
}

/** The ensure entry's answer when no hold is on the instance id: nothing was started. */
export const OLD_LIFE_WAIT_START_NOT_HELD = 'not-held'

/** What `ensureOldLifeWait` answers: the registry's answer, that nothing is installed, or that no hold is on the id. */
export type OldLifeWaitEnsureAnswer =
  | LiveRowSequenceStartAnswer
  | typeof LIVE_ROW_START_NOT_INSTALLED
  | typeof OLD_LIFE_WAIT_START_NOT_HELD

/**
 * Make sure the hold on `instanceId` has its wait running: when the installed hold set holds the id, start, through the
 * installed live-row sequence registry, the sequence's no-launch form on it:
 * its key the hold's old key (or the instance id standing in), seeded with
 * the state last read of the row (`live, unread` when none), entry at step
 * 1, no conversation kept, no launch, alert context `old-life wait`, with
 * the wait's own dependencies (`buildOldLifeWaitDeps`) and its end handler
 * (`handleOldLifeWaitEnd`). Answers the registry's answer (`started`;
 * `already-running` when a wait or a live-row sequence runs on the id, so
 * one wait runs per held instance id and never at once with a sequence on
 * it; `closed` after the registry's close), `not-held` with one line when no
 * hold is on the id, or `not-installed` with one line when no registry or
 * no wait bindings are installed. Never blocks on the wait; never throws. A
 * wait is started only through this entry; the hold step
 * (`oldLifeHoldStep`) calls it for each hold that holds a launch back.
 *
 * [slack] old-life-wait: instanceId=<id>: no old-life hold is on it — no wait started
 * [slack] old-life-wait: instanceId=<id>: no sequence registry or wait bindings are installed — no wait started
 */
export function ensureOldLifeWait(instanceId: string): OldLifeWaitEnsureAnswer {
  const holds = oldLifeHolds
  let hold: OldLifeHold | undefined
  try {
    hold = holds?.holdOf(instanceId)
  } catch {
    hold = undefined
  }
  if (hold === undefined) {
    console.error(oldLifeWaitNotStartedLine(instanceId, OLD_LIFE_WAIT_START_NOT_HELD))
    return OLD_LIFE_WAIT_START_NOT_HELD
  }
  const registry = liveRowSequenceRegistry
  const bindings = oldLifeWaitBindings
  if (registry === undefined || bindings === undefined) {
    console.error(oldLifeWaitNotStartedLine(instanceId, LIVE_ROW_START_NOT_INSTALLED))
    return LIVE_ROW_START_NOT_INSTALLED
  }
  const target: OldLifeWaitTarget = { instanceId, oldKey: hold.oldKey }
  const record = createOldLifeWaitRecord()
  const request: LiveRowSequenceRequest = {
    key: hold.oldKey,
    ref: oldLifeWaitRef(instanceId, hold.oldKey),
    instanceId,
    lastReadState: oldLifeLastReadState.get(instanceId) ?? OLD_LIFE_WAIT_SEED_LIVE_UNREAD,
    entryStep: LIVE_ROW_SEQUENCE_ENTRY_KILL,
    keepsConversation: false,
    retiredKey: false,
    launches: false,
    alertContext: KILL_FAILURE_CONTEXT_OLD_LIFE_WAIT,
  }
  return registry.start(request, {
    deps: buildOldLifeWaitDeps({
      target,
      record,
      clock: bindings.clock,
      log: bindings.log,
      ...(bindings.killFailureAlerts === undefined ? {} : { killFailureAlerts: bindings.killFailureAlerts }),
    }),
    onSettled: (outcome) => handleOldLifeWaitEnd(target, record, outcome, bindings),
  })
}

/**
 * The ensure entry's line when it starts no wait: no hold on
 * the id, or no registry or wait bindings installed:
 *
 * [slack] old-life-wait: instanceId=<id>: no old-life hold is on it — no wait started
 * [slack] old-life-wait: instanceId=<id>: no sequence registry or wait bindings are installed — no wait started
 *
 * Pure.
 */
export function oldLifeWaitNotStartedLine(
  instanceId: string,
  why: typeof OLD_LIFE_WAIT_START_NOT_HELD | typeof LIVE_ROW_START_NOT_INSTALLED,
): string {
  const what = why === OLD_LIFE_WAIT_START_NOT_HELD ? 'no old-life hold is on it' : 'no sequence registry or wait bindings are installed'
  return `${OLD_LIFE_WAIT_LOG_PREFIX} instanceId=${renderLogMessageText(instanceId)}: ${what} — no wait started`
}

/**
 * The no-launch form's end handler: decides what follows the round (`decideOldLifeWaitEnd`,
 * `src/old-life-wait.ts`) and applies it:
 *   - each CONFLICT and UNUSABLE NAME answer met: one `persona-teardown-notice`
 *     entry through the startup-errors recorder (which writes the server-log
 *     line too), worded "during the wait"
 *     (`personaTeardownNoticeEntryText` with
 *     `PERSONA_TEARDOWN_NOTICE_DURING_WAIT`), naming the old key or the
 *     instance id standing in, with the kill outcome's one-line rendering
 *     (`oldLifeWaitRefusalNoticeText`); nothing latches;
 *   - the round's first UNCLASSIFIED answer, when the hold goes on: reported
 *     to the wait's unclassified-error episode on the held instance id
 *     (`OldLifeWaitBindings.unclassifiedErrorEpisodes`): the round that begins the
 *     episode writes nothing, the first round met longer than the alert
 *     threshold after it writes its one `persona-unclassified-error` entry
 *     on the log-only route, and later rounds write none;
 * - the kill-failed mark on the hold, when the round's kill
 *     decided the ordinary alert unstopped, or at step 5;
 *   - each waiting persona's retry timer armed with
 *     `UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD`, uncounted, when the hold goes
 * on; never the old key's, and never a latched persona's, a
 *     persona's held on `ErrInvalidFlags` or a persona's not up
 * (`armOldLifeWaiter`);
 * then one end line (`oldLifeWaitEndLine`). Nothing reaches Slack. Never throws.
 */
function handleOldLifeWaitEnd(
  target: OldLifeWaitTarget,
  record: OldLifeWaitRecord,
  outcome: LiveRowSequenceOutcome,
  bindings: OldLifeWaitBindings,
): void {
  try {
    const holds = oldLifeHolds
    const decision = decideOldLifeWaitEnd({ outcome, answers: record, holdEnded: holds === undefined || holds.holdOf(target.instanceId) === undefined })
    const write = bindings.recordStartupError ?? recordStartupError
    const ref = oldLifeWaitRef(target.instanceId, target.oldKey)
    for (const refusal of decision.notices) {
      write(
        PERSONA_TEARDOWN_NOTICE_LABEL,
        personaTeardownNoticeEntryText(ref, oldLifeWaitRefusalNoticeText(target.instanceId, refusal), PERSONA_TEARDOWN_NOTICE_DURING_WAIT),
      )
    }
    if (decision.reportUnclassified) {
      // one report per round to the old row's episode, keyed by the held instance id.
      if (bindings.unclassifiedErrorEpisodes === undefined) console.error(oldLifeWaitUnclassifiedNotReportedLine(ref))
      else bindings.unclassifiedErrorEpisodes.report(target.instanceId, record.unclassified)
    }
    if (decision.markKillFailed && holds !== undefined) holds.markKillFailed(target.instanceId)
    const armed: string[] = []
    if (decision.armWaiting) {
      for (const persona of oldLifeWaitingPersonas(target.instanceId, bindings)) {
        if (armOldLifeWaiter(persona.key, bindings)) armed.push(persona.key)
      }
    }
    console.error(oldLifeWaitEndLine({ instanceId: target.instanceId, oldKey: target.oldKey, decision, armed }))
  } catch (err) {
    console.error(`${OLD_LIFE_WAIT_LOG_PREFIX} the end of the wait on instanceId=${target.instanceId} could not be handled: ${describeThrownValue(err)}`)
  }
}

/**
 * Arm persona `key`'s retry timer with the held-for-an-old-life cause
 * (`UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD`), never
 * counted, through the installed bindings' arm. A key the bindings'
 * configuration shows outside the applied set is never armed (
 * no retry timer for the old key), and neither is a
 * latched persona (`personaLatchedNow`; the latch stops the
 * timer, whatever the case; a sequence stopped by P's latch arms
 * nothing), a persona held on `ErrInvalidFlags` (`heldGateReadingOf`; a
 * held query that throws counts as held) or a persona not up
 * (`personaUpNow`; the timer stays stopped while P is held or not
 * up, its bring-up owning a persona not up), so a wait's round that a
 * configured persona's own-row latch ended arms only the waiting personas
 * that are not latched. One line each:
 *
 * [slack] old-life-wait: persona=<key>: not in the applied configuration — no retry timer armed
 * [slack] old-life-wait: persona=<key>: latched — no retry timer armed
 * [slack] old-life-wait: persona=<key>: held on ErrInvalidFlags — no retry timer armed
 * [slack] old-life-wait: persona=<key>: not up — no retry timer armed; its bring-up owns it
 *
 * Answers whether it was armed. Never throws.
 */
function armOldLifeWaiter(key: string, bindings: OldLifeWaitBindings | undefined = oldLifeWaitBindings): boolean {
  return armOldLifeWaiterAnswer(key, bindings) === OLD_LIFE_WAITER_ARMED
}

/** {@link armOldLifeWaiterAnswer}: the timer was armed. */
const OLD_LIFE_WAITER_ARMED = 'armed'
/** {@link armOldLifeWaiterAnswer}: the arm was skipped on purpose, with its own line (not applied, latched, held, not up). */
const OLD_LIFE_WAITER_SKIPPED = 'skipped'
/** {@link armOldLifeWaiterAnswer}: an arm was asked for and not made (no bindings, the arm refused or threw). */
const OLD_LIFE_WAITER_NOT_ARMED = 'not-armed'

/**
 * {@link armOldLifeWaiter}, answering whether the timer was armed, the arm
 * was skipped on purpose (each skip logs its own line) or an arm was asked
 * for and not made. Never throws.
 */
function armOldLifeWaiterAnswer(
  key: string,
  bindings: OldLifeWaitBindings | undefined = oldLifeWaitBindings,
): typeof OLD_LIFE_WAITER_ARMED | typeof OLD_LIFE_WAITER_SKIPPED | typeof OLD_LIFE_WAITER_NOT_ARMED {
  if (bindings === undefined) return OLD_LIFE_WAITER_NOT_ARMED
  if (isKnownUnapplied(key, bindings)) {
    console.error(oldLifeWaitNotAppliedLine(key))
    return OLD_LIFE_WAITER_SKIPPED
  }
  if (personaLatchedNow(key)) {
    console.error(oldLifeWaitLatchedLine(key))
    return OLD_LIFE_WAITER_SKIPPED
  }
  if (heldGateReadingOf(key) !== undefined) {
    console.error(oldLifeWaitHeldLine(key))
    return OLD_LIFE_WAITER_SKIPPED
  }
  if (!personaUpNow(key)) {
    console.error(oldLifeWaitNotUpLine(key))
    return OLD_LIFE_WAITER_SKIPPED
  }
  try {
    return bindings.retryArm.arm(key, { kind: OLD_LIFE_HOLD_ARM_CAUSE_LABEL }) === true ? OLD_LIFE_WAITER_ARMED : OLD_LIFE_WAITER_NOT_ARMED
  } catch (err) {
    console.error(`${OLD_LIFE_WAIT_LOG_PREFIX} persona=${key}: arming the retry timer failed: ${describeThrownValue(err)}`)
    return OLD_LIFE_WAITER_NOT_ARMED
  }
}

/**
 * The line of a waiting persona's key the applied configuration does not
 * hold, so no retry timer is armed for it (`armOldLifeWaiter`
 *):
 *
 * [slack] old-life-wait: persona=<key>: not in the applied configuration — no retry timer armed
 *
 * Pure.
 */
export function oldLifeWaitNotAppliedLine(key: string): string {
  return `${OLD_LIFE_WAIT_LOG_PREFIX} persona=${key}: not in the applied configuration — no retry timer armed`
}

/**
 * The line of a waiting persona that is latched, so no retry timer is armed
 * for it (`armOldLifeWaiter`):
 *
 * [slack] old-life-wait: persona=<key>: latched — no retry timer armed
 *
 * Pure.
 */
export function oldLifeWaitLatchedLine(key: string): string {
  return `${OLD_LIFE_WAIT_LOG_PREFIX} persona=${key}: latched — no retry timer armed`
}

/**
 * The line of a waiting persona held on `ErrInvalidFlags`, so no retry timer
 * is armed for it (`armOldLifeWaiter`):
 *
 * [slack] old-life-wait: persona=<key>: held on ErrInvalidFlags — no retry timer armed
 *
 * Pure.
 */
export function oldLifeWaitHeldLine(key: string): string {
  return `${OLD_LIFE_WAIT_LOG_PREFIX} persona=${key}: held on ErrInvalidFlags — no retry timer armed`
}

/**
 * The line of a waiting persona that is not up, so no retry timer is armed
 * for it; its bring-up owns it (`armOldLifeWaiter`):
 *
 * [slack] old-life-wait: persona=<key>: not up — no retry timer armed; its bring-up owns it
 *
 * Pure.
 */
export function oldLifeWaitNotUpLine(key: string): string {
  return `${OLD_LIFE_WAIT_LOG_PREFIX} persona=${key}: not up — no retry timer armed; its bring-up owns it`
}

/**
 * Whether persona `key` is up now, as the server's keep-going query tells
 * (`PersonaKillKeepGoingQuery.isPersonaUp`: serving, its bring-up `up`, its
 * key applied). With no query installed, up (nothing tells
 * otherwise); a query that throws counts as not up. Never throws.
 */
function personaUpNow(key: string): boolean {
  if (!personaEligibleNow(key)) return false
  const query = personaKillKeepGoingQuery
  if (query === undefined) return true
  try {
    return query.isPersonaUp(key) === true
  } catch {
    return false
  }
}

/** The wait's arm cause, held to the retry controller's label by its type (the same string). */
const OLD_LIFE_HOLD_ARM_CAUSE_LABEL: typeof OLD_LIFE_WAIT_ARM_CAUSE = UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD

/**
 * Whether an old-life wait step runs for a hold persona `key` waits on
 * (the glossary's "in flight for P"): the hold set's
 * waits-on query over the applied persona (its working directory, its own
 * `cscb_<key>`), each hold's instance id asked of the registry's no-launch
 * query. False with no hold set, registry or bindings installed, or for a
 * key not applied. Never throws.
 */
export function isOldLifeWaitRunningFor(key: string): boolean {
  const holds = oldLifeHolds
  const registry = liveRowSequenceRegistry
  if (holds === undefined || registry === undefined) return false
  const persona = oldLifeAppliedPersona(key)
  if (persona === undefined) return false
  try {
    return holds.holdsWaitedOnBy(persona).some((hold) => registry.isNoLaunchRunning(hold.instanceId))
  } catch {
    return false
  }
}

/**
 * Whether persona `key` waits on an old-life hold whose kill is marked failed
 * (state 4): the hold set's `waitsOnKillFailed` over
 * the applied persona. The mark lasts until the hold ends. False with no hold
 * set or bindings installed, or for a key not applied. Never throws.
 */
export function waitsOnKillFailedHold(key: string): boolean {
  const holds = oldLifeHolds
  if (holds === undefined) return false
  const persona = oldLifeAppliedPersona(key)
  if (persona === undefined) return false
  try {
    return holds.waitsOnKillFailed(persona) === true
  } catch {
    return false
  }
}

/**
 * Whether persona `key`'s own row (`cscb_<key>`) is held for an old life
 * the installed hold set holds that instance id. A
 * destructive modify's same-key old life and a row the start sweep swept for
 * its `cwd` whose kill did not succeed are such rows. False with no hold set
 * installed. Makes no agent-director call; never throws.
 */
export function isOwnRowOldLifeHeld(key: string): boolean {
  const holds = oldLifeHolds
  if (holds === undefined) return false
  try {
    return holds.holdOf(personaInstanceId(key)) !== undefined
  } catch {
    return false
  }
}

/**
 * The held-directory query of session admission (
 * `SessionAdmissionOptions.heldDirectory`, `src/registry.ts`): every hold of
 * the installed hold set whose directory is `path` by real path, as the held
 * directory (the first hold's real path) and every held old instance id, in
 * begin order; undefined when none is, or with no hold set installed (before
 * `main()` has built it). A hold-set read that throws is passed on, so the
 * admission counts it as held. Makes no agent-director call.
 */
export function oldLifeHeldDirectory(path: string): SessionHeldDirectory | undefined {
  const holds = oldLifeHolds
  if (holds === undefined) return undefined
  const held = holds.holdsOnDirectory(path)
  if (held.length === 0) return undefined
  return { directory: held[0]!.realDirectory, instanceIds: held.map((hold) => hold.instanceId) }
}

/**
 * "A live-row sequence or an old-life wait step runs for P" (
 * the lost-message state's sequence/wait input): `isLiveRowSequenceRunning` or
 * `isOldLifeWaitRunningFor`. Never throws.
 */
export function isSequenceOrOldLifeWaitRunning(key: string): boolean {
  return isLiveRowSequenceRunning(key) || isOldLifeWaitRunningFor(key)
}

/**
 * Which work in flight blocks a retry of persona `key`'s timer, first that holds: a launch call (`isLaunchInFlight`); an
 * old-life wait on its own `cscb_<key>`; its live-row sequence
 * (`isLiveRowSequenceRunning`); an old-life wait step for a hold it waits on
 * (`isOldLifeWaitRunningFor`). Undefined when none does. The server's
 * "blocks a retry" is true exactly when this answers a cause. Never throws.
 */
export function personaRetryBlockCause(key: string): RetryBlockCause | undefined {
  return retryBlockCauseOf(key, false)
}

/**
 * The one list of "blocks a retry" causes, in order, behind
 * `personaRetryBlockCause` and the pending-row rule's gate
 * (`buildPendingRowRuleDeps`): `exceptOwnLaunch` (the collision ladder's
 * `pending` step, inside the launch it belongs to, before any launch call of
 * its own) leaves the launch call in flight out and asks the other causes.
 * Never throws.
 */
function retryBlockCauseOf(key: string, exceptOwnLaunch: boolean): RetryBlockCause | undefined {
  if (!exceptOwnLaunch && isLaunchInFlight(key)) return RETRY_BLOCK_LAUNCH
  if (liveRowSequenceRegistry?.isNoLaunchRunning(personaInstanceId(key)) === true) return RETRY_BLOCK_OLD_LIFE_WAIT
  if (isLiveRowSequenceRunning(key)) return RETRY_BLOCK_LIVE_ROW_SEQUENCE
  if (isOldLifeWaitRunningFor(key)) return RETRY_BLOCK_OLD_LIFE_WAIT
  return undefined
}

/**
 * The live-row sequence gate for persona `key` at `site`, as the restart
 * path asks it: `isLiveRowSequenceRunning(key)`;
 * when what runs on its own `cscb_<key>` is an old-life wait, which launches
 * no one, the persona is recorded as waiting on that hold and its retry
 * timer is armed with the held-for-an-old-life cause too
 * (`oldLifeWaitRefusal`), so the persona is retried once the wait is over. For a key outside the applied set whose own row's old-life wait
 * runs (the wait on a removed key's row) the gate answers
 * false with nothing armed, so the restart path's not-up gate (the relaunch
 * gate) answers for the key. Never throws.
 */
export function liveRowSequenceGate(key: string, site: string): boolean {
  if (!isLiveRowSequenceRunning(key)) return false
  if (isKnownUnapplied(key) && liveRowSequenceRegistry?.isNoLaunchRunning(personaInstanceId(key)) === true) return false
  oldLifeWaitRefusal(key, keyRef(key), site)
  return true
}

/**
 * When an old-life wait runs on persona `key`'s own `cscb_<key>` (
 * bullet 2): record the persona as waiting on that hold
 * (`recordOwnRowWaiting`), so the hold's end retries it at once and its
 * teardown forgets it there; arm its retry timer with the
 * held-for-an-old-life cause (`armOldLifeHoldTimer`), log one line and answer
 * true; otherwise false, with nothing done. Never throws.
 *
 * [slack] <site>: <ref> waits on the old-life wait running on its own row — its retry timer is armed (held-for-old-life) (sequence-waiting)
 */
function oldLifeWaitRefusal(key: string, ref: string, site: string): boolean {
  if (liveRowSequenceRegistry?.isNoLaunchRunning(personaInstanceId(key)) !== true) return false
  recordOwnRowWaiting(key)
  console.error(oldLifeWaitRefusalLine(site, ref, armOldLifeHoldTimer(key)))
  return true
}

/**
 * Record persona `key` as waiting on the hold on its own `cscb_<key>`
 * (`OldLifeHoldSet.recordWaiting`), as the hold step records
 * a persona on a hold on its working directory: the hold's end then retries
 * it (`createOldLifeHoldEndRetry`), and its teardown forgets it there and
 * stops the wait when no persona left waits on the hold
 * (`forgetOldLifeWaits`). A key the installed bindings' configuration shows
 * outside the applied set is not recorded, nor anything
 * with no hold set installed or no hold on that id. Never throws.
 */
function recordOwnRowWaiting(key: string): void {
  const holds = oldLifeHolds
  if (holds === undefined || isKnownUnapplied(key)) return
  try {
    holds.recordWaiting(personaInstanceId(key), key)
  } catch {
    // Not reached (the hold set never throws).
  }
}

/**
 * The line of a launch refused because an old-life wait runs on the
 * persona's own row (`armed`: whether its retry timer was
 * armed, as `oldLifeHoldLaunchLine` takes it, `OLD_LIFE_HOLD_ARM_SKIPPED` for
 * an arm skipped on purpose):
 *
 * [slack] <site>: <ref> waits on the old-life wait running on its own row — its retry timer is armed (held-for-old-life) (sequence-waiting)
 * [slack] <site>: <ref> waits on the old-life wait running on its own row — its retry timer could not be armed (sequence-waiting)
 * [slack] <site>: <ref> waits on the old-life wait running on its own row — its retry timer is not armed: the step skips this persona, as the line before says (sequence-waiting)
 *
 * Pure.
 */
export function oldLifeWaitRefusalLine(site: string, ref: string, armed: boolean | typeof OLD_LIFE_HOLD_ARM_SKIPPED): string {
  const timer =
    armed === OLD_LIFE_HOLD_ARM_SKIPPED
      ? OLD_LIFE_HOLD_SKIPPED_TIMER_PHRASE
      : armed
        ? `its retry timer is armed (${UNAVAILABLE_RETRY_CAUSE_OLD_LIFE_HOLD})`
        : 'its retry timer could not be armed'
  return `[slack] ${site}: ${ref} waits on the old-life wait running on its own row — ${timer} (sequence-waiting)`
}

// ---------------------------------------------------------------------------
// reconcileOrphans — the start sweep
// ---------------------------------------------------------------------------

/**
 * What the start sweep did, in the contract summary counts. Every listed
 * row is counted once, so `listed` is `killed + kept + leftForLatch`; no row
 * is ever deleted.
 */
export interface OrphanReconcileResult {
  /** Rows the sweep's one `list` returned. */
  listed: number
  /**
   * Rows whose kill's success stands: any `kill_sent`, `ErrSpawnNotFound`,
   * GONE, or a `status` read between tries that found the row finished, a
   * success after a survivor-naming failure included.
   */
  killed: number
  /**
   * Listed rows neither killed nor left for a latch: finished rows (never
   * killed), rows that match their persona, rows whose directory check is
   * deferred, rows whose kill did not succeed (`killFailed`), and rows a
   * shutdown or a version re-check's stop left unreached.
   */
  kept: number
  /** Of `kept`, the rows given a kill that did not succeed, a kill whose tries a shutdown stopped included. */
  killFailed: number
  /**
   * Keys recorded as retired with the cause `absent-at-start`, in the sweep's
   * one batch record (`recordAbsentPersonaKeys`):
   * every key the batch named, an already-recorded key and those held only
   * in memory after a failed write included (design A3). 0 with no store
   * installed.
   */
  recordedAsRetired: number
  /**
   * Listed rows left unkilled because their persona latched in the sweep, or
   * was latched when it ran (`latchFromListedRows`):
   * each such persona's own row and every row labelled with it, in any state.
   */
  leftForLatch: number
}

/** A start sweep that did nothing (dry run, or a failed list). */
function emptySweepResult(): OrphanReconcileResult {
  return { listed: 0, killed: 0, kept: 0, killFailed: 0, recordedAsRetired: 0, leftForLatch: 0 }
}

/**
 * The start sweep's one summary line, the last line of every
 * sweep that listed its rows, a sweep a shutdown stopped included:
 *
 * [slack] reconcileOrphans: summary — listed=<n> killed=<n> kept=<n> (kill-failed=<n>) recorded-as-retired=<n> left-unkilled-for-latch=<n>
 *
 * Pure.
 */
export function startSweepSummaryLine(result: Readonly<OrphanReconcileResult>): string {
  return (
    `[slack] reconcileOrphans: summary — listed=${result.listed} killed=${result.killed} kept=${result.kept} ` +
    `(kill-failed=${result.killFailed}) recorded-as-retired=${result.recordedAsRetired} ` +
    `left-unkilled-for-latch=${result.leftForLatch}`
  )
}

/** A listed row the sweep left as it was because its persona latched. */
const SWEEP_ROW_LEFT_FOR_LATCH = 'left-for-latch'
/** A listed row given no kill and kept: finished, matching its persona, directory-deferred, or not reached after a stop. */
const SWEEP_ROW_KEPT = 'kept'
/** A listed row whose kill's success stands. */
const SWEEP_ROW_KILLED = 'killed'
/** A listed row given a kill that did not succeed: kept. */
const SWEEP_ROW_KILL_FAILED = 'kill-failed'

/** What the start sweep did with one listed row. */
type SweepRowDisposition =
  | typeof SWEEP_ROW_LEFT_FOR_LATCH
  | typeof SWEEP_ROW_KEPT
  | typeof SWEEP_ROW_KILLED
  | typeof SWEEP_ROW_KILL_FAILED

/** The only list fields the start sweep consumes; newer binaries omit Full Row details. */
type SweepLightRow = Pick<ListRow, 'instance_id' | 'state' | 'parent_id' | 'labels' | 'agent'>

/** List facts plus details read only with get, never from the client's legacy ListRow type. */
type SweepRow = SweepLightRow & Partial<Pick<GetResult, 'cwd' | 'tmux_session_name' | 'launch_started_at' | 'liveness_note'>> & {
  readonly fullRowRead?: 'ready' | 'failed' | 'gone'
}

/**
 * One listed row as the start sweep handled it: its Light Row facts and
 * Full Row details, what the sweep did with it, and, for a
 * row given a kill, the bounded retry's result (the outcome that stands, how
 * the tries ended and the alert decision). The sweep keeps one per listed
 * row, in list order; its counts and its post-kill findMissing run are taken
 * from them.
 */
interface SweepRowRecord {
  readonly row: SweepRow
  readonly disposition: SweepRowDisposition
  readonly kill?: KillRetryResult
}

/** The sweep's counts over its per-row records (`listed` = every record). Pure. */
function sweepResultOf(records: readonly SweepRowRecord[], recordedAsRetired: number): OrphanReconcileResult {
  const result = emptySweepResult()
  result.listed = records.length
  result.recordedAsRetired = recordedAsRetired
  for (const { disposition } of records) {
    if (disposition === SWEEP_ROW_LEFT_FOR_LATCH) result.leftForLatch++
    else if (disposition === SWEEP_ROW_KILLED) result.killed++
    else {
      result.kept++
      if (disposition === SWEEP_ROW_KILL_FAILED) result.killFailed++
    }
  }
  return result
}

/**
 * What the start sweep does with a row that has a `persona` label (
 * amended by): `sweep` it with
 * a reason, `keep` it, or keep it with its `cwd` check `deferred` to the
 * persona's launch. A row is kept only when its label names an applied
 * persona, its instance ID is that persona's `cscb_<key>`, and its `cwd`
 * matches the persona's working directory by real path. When that working
 * directory cannot be resolved to a real path (a directory-broken persona)
 * and the row's `cwd` has no real path either or equals the configured path
 * lexically (`cwdCheckDeferred`), the `cwd` condition cannot be evaluated and
 * is deferred; the other conditions still apply. A row whose `cwd` resolves
 * to an existing directory is swept as `wrong cwd`. A swept row is killed
 * with the result checked only when it is listed live, a finished one is
 * never killed, and no swept row is deleted (`killStartSweepRow`). A row
 * with no `persona` label never gets here: it is a pre-persona row, killed
 * when live and kept the same way.
 */
function sweepDecision(
  row: SweepRow,
  persona: Persona | undefined,
  home: string,
): { action: 'sweep'; reason: string } | { action: 'keep' } | { action: 'deferred'; persona: Persona } {
  if (!persona) return { action: 'sweep', reason: 'absent persona' }
  if (row.instance_id !== personaInstanceId(persona.key)) return { action: 'sweep', reason: 'wrong instance ID' }
  // Unknown directory data never authorizes a wrong-cwd decision, in any state.
  if (!row.cwd) return { action: 'keep' }
  const comparison = compareRowToPersona(row, persona, home)
  if (comparison.cwdCheckDeferred) return { action: 'deferred', persona }
  if (!comparison.cwdMatches) return { action: 'sweep', reason: 'wrong cwd' }
  return { action: 'keep' }
}

/**
 * Which row a start-sweep kill is for, in its lines and its `orphan-cleanup`
 * entry: a swept row (`persona` is the persona reference when the persona is
 * applied, else the raw label value) or a pre-persona row (no `persona`
 * label), and the applied persona the row's label names
 * (`configuredKey`, undefined for an absent persona and a pre-persona row),
 * for whom an ENVIRONMENT or CONFIG answer raises its outage (
 * design A3).
 */
interface StartSweepKillTarget {
  readonly persona?: string
  readonly configuredKey?: string
}

/** How a start-sweep kill's lines and entry name the row (`<what> instanceId=<id>[ persona=<persona>]`). */
function startSweepRowName(instanceId: string, persona: string | undefined): string {
  return persona === undefined ? `pre-persona row instanceId=${instanceId}` : `orphan instanceId=${instanceId} persona=${persona}`
}

/**
 * The start sweep's line for a kill of row `instanceId` (named `persona`;
 * none for a pre-persona row) whose success stands with `outcome`
 * (`killStartSweepRow`), `<outcome>` being
 * `describeKillOutcome`'s rendering:
 *
 *   [slack] reconcileOrphans: kill succeeded for <row name> (<outcome>) — row kept
 *
 * Pure.
 */
export function startSweepKillSucceededLine(instanceId: string, persona: string | undefined, outcome: KillOutcome): string {
  return `${SWEEP_LOG_PREFIX}: kill succeeded for ${startSweepRowName(instanceId, persona)} (${describeKillOutcome(outcome)}) — row kept`
}

/** What the start sweep's swept-row line is built from (`startSweepSweepingRowLine`). */
export interface StartSweepSweepingRowLineInput {
  /** Why the row is swept: `absent persona`, `wrong instance ID` or `wrong cwd`. */
  readonly reason: string
  /** The persona reference when the persona is applied, else the row's `persona` label value. */
  readonly persona: string
  readonly instanceId: string
  readonly state: string
  /** The row's `cwd`, named for a row swept for it only. */
  readonly cwd?: string
  /** Whether the row is live, so it is killed; a finished row is never killed. */
  readonly live: boolean
}

/**
 * The start sweep's line for a swept row: why it is swept
 * and whether it is killed; the row is kept either way:
 *
 * [slack] reconcileOrphans: sweeping row (<reason>) persona=<persona> instanceId=<id> state=<state>[ cwd=<cwd>] — it is live, so it is killed; the row is kept
 * [slack] reconcileOrphans: sweeping row (<reason>) persona=<persona> instanceId=<id> state=<state>[ cwd=<cwd>] — it is finished, so it is not killed (a finished row is never killed); the row is kept
 *
 * Pure.
 */
export function startSweepSweepingRowLine(input: StartSweepSweepingRowLineInput): string {
  const cwdDetail = input.cwd === undefined ? '' : ` cwd=${input.cwd}`
  const what = input.live
    ? 'it is live, so it is killed; the row is kept'
    : 'it is finished, so it is not killed (a finished row is never killed); the row is kept'
  return `${SWEEP_LOG_PREFIX}: sweeping row (${input.reason}) persona=${input.persona} instanceId=${input.instanceId} state=${input.state}${cwdDetail} — ${what}`
}

/** What a start-sweep kill's `orphan-cleanup` entry is built from (`startSweepKillFailedEntry`). */
export interface StartSweepKillFailedEntryInput {
  /** The row's instance id. */
  readonly instanceId: string
  /** The swept row's persona reference or label value; absent for a pre-persona row. */
  readonly persona?: string
  /** The state the sweep listed the row in. */
  readonly state: string
  /** The row's tmux session name read with get. */
  readonly session: string
  /** The outcome that stands, rendered (`describeKillOutcome`: its class, name and redacted description). */
  readonly outcome: string
  /** True when a shutdown stopped the kill's tries: no alert text follows. */
  readonly stoppedAtShutdown: boolean
}

/**
 * The text of a start-sweep kill's `orphan-cleanup` entry: the row, its listed state, its tmux session and the outcome
 * that stands with its class; for a kill whose tries a shutdown stopped, that
 * no kill-failure alert is raised:
 *
 *   kill did not succeed for <orphan instanceId=<id> persona=<persona>|pre-persona row instanceId=<id>> state=<state> tmux_session=<session>: <outcome>[; its tries were stopped because the server is shutting down, so no kill-failure alert is raised]; row kept, its session may still be running
 *
 * The sweep appends the kill-failure alert's ordinary version to it when the
 * retry decided it and no shutdown stopped the tries (`; kill-failure alert:
 * <entry>`). Pure.
 */
export function startSweepKillFailedEntry(input: StartSweepKillFailedEntryInput): string {
  const stopped = input.stoppedAtShutdown
    ? '; its tries were stopped because the server is shutting down, so no kill-failure alert is raised'
    : ''
  return (
    `kill did not succeed for ${startSweepRowName(input.instanceId, input.persona)} state=${input.state} ` +
    `tmux_session=${input.session}: ${input.outcome}${stopped}; row kept, its session may still be running`
  )
}

/** A start-sweep kill's stop cause (`startSweepStoppedKillLine`): the server began shutting down during its tries. */
export const START_SWEEP_KILL_STOP_SHUTDOWN = 'the server is shutting down'
/**
 * A start-sweep kill's stop cause (`startSweepStoppedKillLine`): the
 * `ErrInvalidFlags` re-check of the outcome that stands decided that the
 * server stops.
 */
export const START_SWEEP_KILL_STOP_RECHECK = 'the version re-check decided that the server stops; row kept; the sweep makes no further call'

/** Why a start-sweep kill's tries were stopped (`startSweepStoppedKillLine`). */
export type StartSweepKillStopCause = typeof START_SWEEP_KILL_STOP_SHUTDOWN | typeof START_SWEEP_KILL_STOP_RECHECK

/**
 * The start sweep's one line for a kill whose tries were stopped, by a
 * shutdown (`START_SWEEP_KILL_STOP_SHUTDOWN`) or by a version re-check that
 * decided that the server stops (`START_SWEEP_KILL_STOP_RECHECK`): the row, the context, the cause, the last
 * outcome's class, and the descriptions the retry's alert decision carries
 * (`describeKillFailureDescriptions`), the latest survivor-naming one
 * included when a try returned one; no alert is raised:
 *
 * [slack] reconcileOrphans: kill tries for <row name> (start sweep) were stopped: <cause>; its last outcome's class: <class>; no kill-failure alert is raised; <descriptions> ([])
 *
 * `` is cited for the re-check's cause. Pure.
 */
export function startSweepStoppedKillLine(
  instanceId: string,
  persona: string | undefined,
  retried: KillRetryResult,
  cause: StartSweepKillStopCause,
): string {
  const { outcome } = retried
  const lastClass = outcome.kind === KILL_OUTCOME_NOT_KILLED ? outcome.errorClass : outcome.kind
  return (
    `${SWEEP_LOG_PREFIX}: kill tries for ${startSweepRowName(instanceId, persona)} (${KILL_FAILURE_CONTEXT_START_SWEEP}) ` +
    `were stopped: ${cause}; its last outcome's class: ${lastClass}; no kill-failure alert is raised; ` +
    `${describeKillFailureDescriptions(retried.alert)}`
  )
}

/**
 * One start-sweep kill of a row listed live: the bounded retry with the pass's budget, clock and
 * keep-going check (`sweepKill`), its result checked. The row is kept
 * whatever the outcome: the sweep deletes no row. A row with no `persona`
 * label (a pre-persona row, an id that is never a persona's
 * `cscb_<key>`, so no launch reuses or resumes it) is killed and kept the
 * same way; `expire` removes kept rows later. Answers the retry's result.
 * Never throws.
 *
 * [slack] reconcileOrphans: killing <row name> state=<state> tmux_session=<session>; the row is kept whatever the outcome
 *   [slack] reconcileOrphans: kill succeeded for <row name> (<outcome>) — row kept
 *
 * `<outcome>` is `describeKillOutcome`'s rendering, `kill_sent` included; a
 * success with `kill_sent` false or absent, `ErrSpawnNotFound`, GONE and a
 * read between tries that found the row finished are successes. A kill whose
 * success stands writes the kill-failure alert's survivor version, when the
 * retry decided it, as one `persona-kill-survivor` entry naming the row
 * (`recordSweepSurvivorAlert`). A kill that did not
 * succeed records one `orphan-cleanup` entry (`startSweepKillFailedEntry`),
 * whatever its class: a CONFLICT or an UNUSABLE NAME answer is routed so,
 * and latches no one, a configured persona's own row
 * included; an ENVIRONMENT or a CONFIG answer is recorded so too, besides
 * its outage for `target.configuredKey` (`sweepKill`). The entry carries the
 * kill-failure alert's ordinary version when the retry decided it (an
 * `ErrTmuxKillFailed` that stands, or any failure after a survivor-naming
 * one; `sweepOrdinaryAlertTail`), except for a kill whose tries a shutdown
 * stopped: its entry carries no alert text, and one line quotes the
 * descriptions, the latest survivor-naming one included
 * (`startSweepStoppedKillLine`). A kill whose `ErrInvalidFlags` re-check
 * decided that the server stops (`stop.stopping` is then set) is one whose
 * tries a shutdown stopped: the same one line, with the re-check's cause, and
 * its `orphan-cleanup` entry with no alert text, and nothing more. Nothing is posted, no retry timer is armed and
 * nothing latches.
 */
async function killStartSweepRow(pass: SweepPass, row: SweepRow, target: StartSweepKillTarget): Promise<KillRetryResult> {
  const id = row.instance_id
  const name = startSweepRowName(id, target.persona)
  console.error(
    `${SWEEP_LOG_PREFIX}: killing ${name} state=${row.state} tmux_session=${row.tmux_session_name ?? 'unknown'}; the row is kept whatever the outcome`,
  )
  const retried = await sweepKill(pass, id, row.state, target.configuredKey)
  const { outcome, alert } = retried
  if (killLetsNextStepRun(outcome)) {
    console.error(startSweepKillSucceededLine(id, target.persona, outcome))
    recordSweepSurvivorAlert(row, alert)
    return retried
  }
  // a kill whose version re-check decided
  // that the server stops is a kill that a shutdown stopped: its one line,
  // quoting the latest survivor-naming description, then its entry with no
  // alert text.
  const stoppedByRecheck = pass.stop.stopping
  const stoppedAtShutdown = stoppedByRecheck || (retried.end === KILL_RETRY_END_STOPPED && sweepShuttingDown(pass))
  if (stoppedAtShutdown) {
    const cause = stoppedByRecheck ? START_SWEEP_KILL_STOP_RECHECK : START_SWEEP_KILL_STOP_SHUTDOWN
    console.error(startSweepStoppedKillLine(id, target.persona, retried, cause))
  }
  const entry = startSweepKillFailedEntry({
    instanceId: id,
    ...(target.persona === undefined ? {} : { persona: target.persona }),
    state: row.state,
    session: typeof row.tmux_session_name === 'string' ? row.tmux_session_name : '',
    outcome: describeKillOutcome(outcome),
    stoppedAtShutdown,
  })
  recordStartupError(ORPHAN_CLEANUP_LABEL, stoppedAtShutdown ? entry : entry + sweepOrdinaryAlertTail(row, alert))
  return retried
}

/**
 * The kill-failure alert for a start-sweep kill of `row`: the route `selectKillFailureAlertRoute` gives for the
 * start sweep (the sweep acts for no persona: no destination, no episode, no
 * retry timer) and the entry's text, `instanceId=<id> (start sweep): <text>`,
 * the text naming the row's session and its instance id (a pre-persona row's
 * id as it is) with the start sweep's closing sentence, unescaped. Undefined
 * when `alert` is not of `version`. Never throws.
 */
function sweepKillAlertEntry(
  row: SweepRow,
  alert: KillRetryAlert,
  version: typeof KILL_FAILURE_VERSION_ORDINARY | typeof KILL_FAILURE_VERSION_SURVIVOR,
): { readonly classLabel: string; readonly entry: string } | undefined {
  try {
    const session = typeof row.tmux_session_name === 'string' ? row.tmux_session_name : ''
    const content = killFailureAlertContentOf(alert, session, row.instance_id)
    if (content === undefined || content.version !== version) return undefined
    const route = selectKillFailureAlertRoute({ version, context: KILL_FAILURE_CONTEXT_START_SWEEP, configured: false, latched: false })
    if (route.classLabel === undefined) return undefined
    const text = killFailureAlertText(content, route.closing, false)
    return { classLabel: route.classLabel, entry: killFailureAlertEntryText(`instanceId=${row.instance_id}`, KILL_FAILURE_CONTEXT_START_SWEEP, text) }
  } catch (err) {
    console.error(`${SWEEP_LOG_PREFIX}: building the kill-failure alert for instanceId=${row.instance_id} failed: ${describeThrownValue(err)}`)
    return undefined
  }
}

/**
 * The tail a start-sweep kill's `orphan-cleanup` entry gains for the
 * kill-failure alert's ordinary version:
 * `; kill-failure alert: <entry>` when the retry decided it (an
 * `ErrTmuxKillFailed` that stands, or any failure after a survivor-naming
 * one), else the empty string, so the entry stays as it was. Never throws.
 */
function sweepOrdinaryAlertTail(row: SweepRow, alert: KillRetryAlert): string {
  const built = sweepKillAlertEntry(row, alert, KILL_FAILURE_VERSION_ORDINARY)
  return built === undefined ? '' : `; kill-failure alert: ${built.entry}`
}

/**
 * After a start-sweep kill whose success stands: when the retry decided the
 * survivor version (a survivor-naming `ErrTmuxKillFailed` earlier in its
 * tries), one `persona-kill-survivor`
 * entry names the row with the survivor text and the start sweep's closing
 * sentence, its writer also writing the server-log line. Nothing else is
 * done: the row counts as killed. Never throws.
 */
function recordSweepSurvivorAlert(row: SweepRow, alert: KillRetryAlert): void {
  const built = sweepKillAlertEntry(row, alert, KILL_FAILURE_VERSION_SURVIVOR)
  if (built !== undefined) recordStartupError(built.classLabel, built.entry)
}

/**
 * The start sweep's stops. `stopping`: a kill's `ErrInvalidFlags` re-check
 * decided that the server stops; once set, the sweep makes
 * no further agent-director call (no kill or findMissing sweep).
 * `shutdownLogged`: the sweep has logged its one shutdown stop line
 * (`START_SWEEP_SHUTDOWN_STOP_LINE`).
 */
interface SweepStop {
  stopping: boolean
  shutdownLogged: boolean
}

/**
 * One start sweep pass's kill context: the sweep's own client, its stops,
 * its pass budget (once one row's kill has used its
 * tries on UNAVAILABLE, every later kill in the pass is made once), the
 * clock its retries wait on, and the server's shutdown query
 * (`sweepShuttingDown`).
 */
interface SweepPass {
  readonly client: Client
  readonly stop: SweepStop
  readonly budget: KillRetryPassBudget
  readonly clock: KillRetryWait
  readonly isShuttingDown: () => boolean
  readonly holdUnavailableReported: Set<string>
}

/** The start sweep's line prefix, its kill retry's lines included. */
const SWEEP_LOG_PREFIX = '[slack] reconcileOrphans'

/**
 * The start sweep's one line when it stops because the server began shutting
 * down, logged once per sweep, before its
 * summary line.
 */
export const START_SWEEP_SHUTDOWN_STOP_LINE =
  `${SWEEP_LOG_PREFIX}: the server began shutting down — the sweep stops: no further kill, status read, findMissing or get, ` +
  'and no further latch, record write or clear; what it did stands, and the rows it left unkilled count as kept'

/**
 * Whether the server has begun shutting down, by the sweep's shutdown query
 * A query that throws counts as shutting down, so the
 * sweep errs toward making no call. Logs nothing. Never throws.
 */
function sweepShuttingDown(pass: SweepPass): boolean {
  try {
    return pass.isShuttingDown() === true
  } catch {
    return true
  }
}

/**
 * Whether the sweep stops here because the server has begun shutting down
 * (`sweepShuttingDown`): when it has, the sweep's one stop line
 * (`START_SWEEP_SHUTDOWN_STOP_LINE`) is logged, the first time only. Never
 * throws.
 */
function sweepStopsAtShutdown(pass: SweepPass): boolean {
  if (!sweepShuttingDown(pass)) return false
  if (!pass.stop.shutdownLogged) {
    pass.stop.shutdownLogged = true
    console.error(START_SWEEP_SHUTDOWN_STOP_LINE)
  }
  return true
}

/**
 * Whether the sweep has stopped: a version re-check
 * decided that the server stops (`stop.stopping`), or the server has begun
 * shutting down (`sweepShuttingDown`). Once it has, an answer that arrives
 * raises no outage. Logs nothing. Never throws.
 */
function sweepStopped(pass: SweepPass): boolean {
  return pass.stop.stopping || sweepShuttingDown(pass)
}

/**
 * The one line for an ENVIRONMENT or CONFIG answer to a start-sweep `call`
 * (its kill, or its `status` read between tries) for configured persona
 * `key` that arrived after the sweep stopped (`sweepStopped`):
 *
 * [slack] reconcileOrphans: the <class> answer to the <call> for persona=<key> came after the sweep stopped — no outage is raised
 *
 * Pure.
 */
export function startSweepOutageNotRaisedLine(key: string, errorClass: string, call: string): string {
  return `${SWEEP_LOG_PREFIX}: the ${errorClass} answer to the ${call} for persona=${key} came after the sweep stopped — no outage is raised`
}

/** Log `startSweepOutageNotRaisedLine`. */
function logSweepOutageNotRaised(key: string, errorClass: string, call: string): void {
  console.error(startSweepOutageNotRaisedLine(key, errorClass, call))
}

/**
 * One start-sweep kill: the bounded retry
 * (`runKillRetry`, `src/kill-retry.ts`) of `instanceId`'s kill on the
 * sweep's own client, seeded with `listedState`, the live state the sweep
 * listed the row in (a finished row is never killed), on the
 * pass's clock and with the pass's budget: up to 3 tries 2 s apart on
 * UNAVAILABLE, until one row of the pass has used its tries that way, after
 * which every later kill in the pass is made once. Each try is one
 * checked kill (`sweepKillTry`); before each further try, one bare `status`
 * read of the row (`sweepKillRead`). The keep-going check is the sweep's
 * shutdown query (`sweepShuttingDown`): once the server has begun shutting
 * down, no further try or read is made and the last try's outcome stands
 * Each try and read is logged with the sweep's
 * prefix. Answers the retry's result; its caller writes the alert
 * decision's entries (`sweepOrdinaryAlertTail`, `recordSweepSurvivorAlert`
 * ).
 *
 * The start sweep is no launch or recovery attempt: nothing latches (a
 * CONFLICT or an UNUSABLE NAME answer is recorded), no retry
 * timer is armed, no `tmux-unresponsive` condition starts and no
 * unclassified-error episode is fed (a class the kill has no row for is
 * UNCLASSIFIED and only recorded). An `ErrInvalidFlags` gets exactly one
 * immediate version re-check (`recheckKillOnInvalidFlags`,
 *); when the outcome that stands is one whose re-check decided that
 * the server stops, `stop.stopping` is set and the caller records the kill
 * as one a shutdown stopped, with no further call.
 * Of the outcome that stands only (design A3, through the
 * tries), an ENVIRONMENT answer raises `tmux-unavailable`, and a CONFIG
 * answer `ad-config-malformed`, for `configuredKey` only: the persona of the
 * applied configuration the row's label names, `undefined` for a row of an
 * absent persona or with no persona label, whose answer is only logged and
 * recorded by the caller. Such an answer
 * raises nothing once the sweep has stopped (`sweepStopped`, asked when the
 * tries end): one line (`logSweepOutageNotRaised`). Never
 * throws.
 */
async function sweepKill(
  pass: SweepPass,
  instanceId: string,
  listedState: string,
  configuredKey: string | undefined,
): Promise<KillRetryResult> {
  const result = await runKillRetry({
    instanceId,
    kill: () => sweepKillTry(pass.client, instanceId),
    read: () => sweepKillRead(pass, instanceId, configuredKey),
    wait: pass.clock,
    lastRead: killRetrySeedOfState(listedState),
    keepGoing: () => !sweepShuttingDown(pass),
    budget: pass.budget,
    log: (line) => console.error(line),
    logPrefix: SWEEP_LOG_PREFIX,
  })
  const { outcome } = result
  if (killOutcomeStopsServer(outcome)) pass.stop.stopping = true
  if (
    configuredKey !== undefined &&
    outcome.kind === KILL_OUTCOME_NOT_KILLED &&
    (outcome.errorClass === AD_ERROR_CLASS_ENVIRONMENT || outcome.errorClass === AD_ERROR_CLASS_CONFIG)
  ) {
    // an answer that arrives after the sweep stopped raises nothing.
    if (sweepStopped(pass)) {
      logSweepOutageNotRaised(configuredKey, outcome.errorClass, 'kill')
      return result
    }
    try {
      if (outcome.errorClass === AD_ERROR_CLASS_ENVIRONMENT) raiseTmuxUnavailable(configuredKey, outcome.error)
      else raiseAdConfigMalformed(configuredKey, outcome.error)
    } catch (err) {
      console.error(
        `${SWEEP_LOG_PREFIX}: raising the outage for persona=${configuredKey} failed: ${describeThrownValue(err)}`,
      )
    }
  }
  return result
}

/**
 * One try of a start-sweep kill: one checked kill of `instanceId` on the
 * sweep's own client, with the `ErrInvalidFlags` re-check
 * (`recheckKillOnInvalidFlags`). Never throws.
 */
async function sweepKillTry(client: Client, instanceId: string): Promise<KillOutcome> {
  return recheckKillOnInvalidFlags(await checkedKill(instanceId, (params) => client.kill(params)))
}

/** Who reads, in the clear line of a start-sweep kill's `status` read between its tries. */
export const START_SWEEP_KILL_STATUS_SITE: OwnRowReadSite = Object.freeze({ site: 'reconcileOrphans', what: 'status read between kill tries' })

/**
 * One `status` read of a swept row between its kill's tries,
 * on the sweep's own client: its state, or no row for `ErrSpawnNotFound` (by
 * name), or a failed read that latches nothing (the start sweep latches only
 * from its `list`; an UNUSABLE NAME answer is a failed read). A CONFIG answer
 * raises `ad-config-malformed` for `configuredKey` only, through its raise
 * entry, arming no retry timer, and is otherwise only logged (
 * design A3); the retry then ends the tries when the row was last
 * read `pending`. Of the row-read rule only the entry clear applies: when the row's id is a key's own (`cscb_<key>`), a read live
 * other than `pending` of a key recorded with its mark set clears its entry
 * (`decideRetiredEntryClear` with the installed store's mark,
 * `clearRetiredEntryOnRead`), the store's one line naming
 * `START_SWEEP_KILL_STATUS_SITE`. A read of `ended` or `missing`, or no row,
 * ends an old-life hold on the row (`noteOldLifeRowRead`).
 * Once the sweep has stopped by the time the read returns (`sweepStopped`),
 * neither the clear, the hold's end nor the CONFIG answer's raise is made
 * What it answers is the same whatever the clear did. Never
 * throws.
 */
async function sweepKillRead(pass: SweepPass, instanceId: string, configuredKey: string | undefined): Promise<KillRetryRead> {
  try {
    const result = await pass.client.status({ instance_id: instanceId })
    if (!sweepStopped(pass)) {
      clearOnSweepKillRead(instanceId, result)
      // a row read `ended` or `missing` ends an old-life hold on it.
      noteOldLifeRowRead(instanceId, { kind: OLD_LIFE_ROW_READ_STATE, state: result.state }, oldLifeReadName(START_SWEEP_KILL_STATUS_SITE))
    }
    return { kind: KILL_RETRY_READ_STATE, state: result.state }
  } catch (err) {
    if (isAdErrorInstance(err, ErrSpawnNotFound)) {
      // no row ends an old-life hold on it.
      if (!sweepStopped(pass)) {
        noteOldLifeRowRead(instanceId, { kind: OLD_LIFE_ROW_READ_NO_ROW }, oldLifeReadName(START_SWEEP_KILL_STATUS_SITE))
      }
      return { kind: KILL_RETRY_READ_NO_ROW }
    }
    if (classifyAdError(err).errorClass === AD_ERROR_CLASS_CONFIG) sweepReadConfigAnswer(pass, instanceId, configuredKey, err)
    return { kind: KILL_RETRY_READ_FAILED, error: err }
  }
}

/**
 * A CONFIG answer at a swept row's between-try read: raised for a configured
 * persona, else one line; once the sweep has stopped (`sweepStopped`) by the
 * time the read returns, nothing is raised, with one line
 * (`logSweepOutageNotRaised`). Never throws.
 */
function sweepReadConfigAnswer(pass: SweepPass, instanceId: string, configuredKey: string | undefined, err: unknown): void {
  if (configuredKey === undefined) {
    console.error(
      `${SWEEP_LOG_PREFIX}: the status read between kill tries for instanceId=${instanceId} answered CONFIG; the row names no persona of the applied configuration, so no outage is raised — logged only`,
    )
    return
  }
  if (sweepStopped(pass)) {
    logSweepOutageNotRaised(configuredKey, AD_ERROR_CLASS_CONFIG, 'status read between kill tries')
    return
  }
  try {
    raiseAdConfigMalformed(configuredKey, err)
  } catch (raiseErr) {
    console.error(
      `${SWEEP_LOG_PREFIX}: raising the outage for persona=${configuredKey} failed: ${describeThrownValue(raiseErr)}`,
    )
  }
}

/**
 * entry clear over a start-sweep kill's between-try `status` read
 * of `instanceId` (`sweepKillRead`): only when the id is a key's own
 * (`cscb_<key>`, configured or not), through `decideRetiredEntryClear` with
 * the installed store's mark and `clearRetiredEntryOnRead` at
 * `START_SWEEP_KILL_STATUS_SITE`. No latch. Never throws.
 */
function clearOnSweepKillRead(instanceId: string, read: { readonly state: string }): void {
  try {
    const key = ownRowKeyOfRowId(instanceId)
    if (key === undefined) return
    const clear = decideRetiredEntryClear({
      key,
      row: { ...read, instance_id: instanceId },
      configured: false,
      retiredMarked: retiredMarkOf(key),
    })
    if (clear !== undefined) clearRetiredEntryOnRead(key, clear, START_SWEEP_KILL_STATUS_SITE)
  } catch (err) {
    // Not reached (nothing above throws); the read's answer is unchanged.
    console.error(`${SWEEP_LOG_PREFIX}: the entry clear on the status read of instanceId=${instanceId} failed: ${describeThrownValue(err)}`)
  }
}

/**
 * The start sweep's post-kill line: what one
 * findMissing run says of the `killedCount` rows the sweep gave a kill call
 * (each read with `readFindMissingRow` and the state the sweep listed it
 * with): `missing` the rows marked missing; `not-judged` the `pending` rows in
 * neither list, which agent-director did not judge (retry later; never a
 * reason to escalate, alert or kill); `still-live` the rest, judged and left
 * live (in `unverified_ids`) or judged alive:
 *
 *   [slack] reconcileOrphans: findMissing after the kills of <n> row(s): missing=<n> [<ids>] still-live=<n> [<ids>] not-judged=<n> [<ids>] — a row that still reads live is killed again by the next start's sweep when it sweeps it; a not-judged row was pending and not judged by this run (retry later)
 *
 * Pure.
 */
export function startSweepPostKillLine(
  killedCount: number,
  missing: readonly string[],
  stillLive: readonly string[],
  notJudged: readonly string[],
): string {
  return (
    `${SWEEP_LOG_PREFIX}: findMissing after the kills of ${killedCount} row(s): ` +
    `missing=${missing.length} [${missing.join(',')}] still-live=${stillLive.length} [${stillLive.join(',')}] ` +
    `not-judged=${notJudged.length} [${notJudged.join(',')}] — a row that still reads live is killed again by the next start's sweep ` +
    'when it sweeps it; a not-judged row was pending and not judged by this run (retry later)'
  )
}

/**
 * The start sweep's post-kill line when its findMissing run failed, after the run's own failure line; the sweep goes on to
 * its summary:
 *
 *   [slack] reconcileOrphans: findMissing after the kills of <n> row(s) failed — each reads as it did, and a live one is killed again by the next start's sweep when it sweeps it
 *
 * Pure.
 */
export function startSweepPostKillFailedLine(killedCount: number): string {
  return (
    `${SWEEP_LOG_PREFIX}: findMissing after the kills of ${killedCount} row(s) failed — each reads as it did, ` +
    "and a live one is killed again by the next start's sweep when it sweeps it"
  )
}

/**
 * After the start sweep's kills, one findMissing run over every row the
 * sweep gave a kill call, swept and pre-persona rows alike, whatever each
 * kill's outcome: `kill` never changes a row's
 * state, so a killed row whose session is gone reads `missing` only once a
 * run marks it, and a later start then leaves it alone; a failed kill's
 * session may be gone all the same, and only the run would tell. A swept
 * `pending` row with no launch start is judged by agent-director's ordinary
 * rules. The caller makes it once, after the last kill, only
 * when at least one kill was made and no stop came first.
 *
 * It is an ordinary run of the memoized, single-flight run every findMissing
 * caller shares (`sharedFindMissingSweep`). The start
 * sweep runs before any launch and before the health check, so no earlier
 * run in this process can be reused; the launches right after it reuse this
 * one within its window. The call goes to the start sweep's client directly,
 * as its list and kills do: it acts for no persona, so no persona's outage
 * flag is raised or cleared by the call. As after any run the server makes,
 * each configured persona's own row listed in `unverified_ids` is then read
 * with one `get` through that persona's `withOutageDetection`
 * (`readListedPersonaRows`; an already-latched persona is skipped), and only
 * a `provenance_conflict` note there, or the persona's own row reading
 * `pending` with no launch start, latches. The run is the
 * start sweep's (`startSweepRun`), so an UNUSABLE NAME answer to one of
 * those `get`s is routed and latches nothing:
 * its routed line, and `refused (<failure>)` in the reads' line. Those
 * `get`s are made only while the server has not begun shutting down when the
 * run returns (`postRunGetsGo`); when it has, the sweep's one
 * stop line is logged then (`sweepStopsAtShutdown`), before its summary. The
 * same check is asked as each `get` settles: one that settles once the
 * server has begun shutting down is not acted on (no latch, clear or
 * episode end, nothing posted; `readListedPersonaRows`). A shutdown begun
 * during a run that then fails is logged by the sweep's end
 * (`endStartSweep`). Never throws.
 *
 * The run's own line, then `startSweepPostKillLine` for the killed rows, or,
 * when the run fails, its failure line and `startSweepPostKillFailedLine`.
 * The start sweep's kill decisions do not depend on these lines.
 */
async function runStartSweepPostKillFindMissing(pass: SweepPass, killed: readonly SweepRowRecord[], protectedIds: ReadonlySet<string>): Promise<void> {
  const r = await sharedFindMissingSweep(() => pass.client.findMissing({}), 'reconcileOrphans', 'the rows the start sweep killed', undefined, {
    startSweepRun: true,
    protectedIds,
    postRunGetsGo: () => !sweepStopsAtShutdown(pass),
  })
  if (!r) {
    console.error(startSweepPostKillFailedLine(killed.length))
    return
  }
  const missing: string[] = []
  const stillLive: string[] = []
  const notJudged: string[] = []
  for (const { row } of killed) {
    const id = row.instance_id
    const reading = readFindMissingRow(r, id, row.state)
    if (reading === FIND_MISSING_ROW_MARKED_MISSING) missing.push(id)
    else if (reading === FIND_MISSING_ROW_NOT_JUDGED) notJudged.push(id)
    else stillLive.push(id)
  }
  console.error(startSweepPostKillLine(killed.length, missing, stillLive, notJudged))
}

/** Who reads, in the own-row lines of the start sweep's `list` rows (`reconcileOrphans`; the persona's ref is added for a configured persona). */
export const START_SWEEP_LIST_SITE: OwnRowReadSite = Object.freeze({ site: 'reconcileOrphans', what: 'start sweep list' })

/**
 * The `startup-errors.log` class of the start sweep's failed `list`
 * (`reconcileOrphans`): one entry, after which the sweep does
 * nothing more.
 */
export const ORPHAN_CLEANUP_LIST_FAILED_LABEL = 'orphan-cleanup-list-failed'

/** A startup sweep could not read the Full Row details it needs. */
export const ORPHAN_CLEANUP_READ_FAILED_LABEL = 'orphan-cleanup-read-failed'

export function startSweepReadFailedLine(instanceId: string, reason: string): string {
  return `instanceId=${instanceId}: ${reason}; no cwd decision is made; a vanished row is not killed`
}

export function startSweepHoldUnavailableLine(instanceId: string): string {
  return `instanceId=${instanceId}: old-life hold could not start because its cwd is unknown`
}

/** One missing-directory hold diagnostic per row per pass, shared by listing and failed-kill holds. */
function reportStartSweepHoldUnavailable(pass: SweepPass, instanceId: string): void {
  if (sweepStopped(pass) || pass.holdUnavailableReported.has(instanceId)) return
  pass.holdUnavailableReported.add(instanceId)
  const line = startSweepHoldUnavailableLine(instanceId)
  console.error(`${SWEEP_LOG_PREFIX}: ${redactSlackLogText(line)}`)
  recordStartupError(ORPHAN_CLEANUP_LABEL, redactSlackLogText(line))
}

/** Read only applied personas' own rows up front, including finished rows for their note/cwd verdicts. */
async function readStartSweepRows(pass: SweepPass, listed: readonly SweepLightRow[], personasByKey: ReadonlyMap<string, Persona>): Promise<SweepRow[]> {
  const rows: SweepRow[] = []
  for (const light of listed) {
    // Explicit projection also discards full fields older binaries still put in list.
    const row: SweepRow = { instance_id: light.instance_id, state: light.state, parent_id: light.parent_id, labels: light.labels, agent: light.agent }
    rows.push(row)
    const ownKey = ownRowKeyOfRowId(row.instance_id)
    if (ownKey !== undefined && personasByKey.has(ownKey)) rows[rows.length - 1] = await readStartSweepRow(pass, row)
  }
  return rows
}

/** One required Full Row read; absence is uncertainty, never authorization to kill a persona row. */
async function readStartSweepRow(pass: SweepPass, row: SweepRow): Promise<SweepRow> {
  if (sweepStopped(pass)) return row
  const ownKey = ownRowKeyOfRowId(row.instance_id)
  const read = ownKey === undefined ? undefined : beginRunningAgentRead(ownKey)
  let result: SweepRow
  let reason: string
  try {
    const full = await pass.client.get({ instance_id: row.instance_id })
    if (sweepStopped(pass)) return row
    if (ownKey !== undefined && read?.current()) observeRunningAgentRow(ownKey, full)
    result = {
      ...row, agent: full.agent, state: full.state, cwd: full.cwd, tmux_session_name: full.tmux_session_name,
      launch_started_at: full.launch_started_at, liveness_note: full.liveness_note, fullRowRead: 'ready',
    }
    if (typeof full.cwd === 'string' && full.cwd !== '') return result
    reason = 'get returned an empty cwd'
  } catch (err) {
    if (sweepStopped(pass)) return row
    const gone = isAdErrorInstance(err, ErrSpawnNotFound)
    if (gone && ownKey !== undefined && read?.current()) forgetRunningAgent(ownKey)
    result = { ...row, fullRowRead: gone ? 'gone' : 'failed' }
    reason = gone ? 'get found no row (it vanished since list)' : `get failed: ${describeAdFailureForLog(err)}`
  } finally {
    read?.finish()
  }
  const entry = startSweepReadFailedLine(row.instance_id, reason)
  console.error(`${SWEEP_LOG_PREFIX}: ${redactSlackLogText(entry)}`)
  recordStartupError(ORPHAN_CLEANUP_READ_FAILED_LABEL, redactSlackLogText(entry))
  return result
}

/**
 * The start sweep's latch pass, made before any kill. Each
 * row whose id is a key's own (`cscb_<key>`, `ownRowKeyOfRowId`), whatever
 * its `persona` label, goes through the shared own-row read's act step
 * (`actOnOwnRowRead`) at `START_SWEEP_LIST_SITE`. Applied personas use their
 * successful Full Rows; other keys need only light facts for the entry clear:
 *
 *   - a configured persona's own row (the installed `ConfiguredPersonaQuery`)
 *     that reads `pending` with no launch start latches it with "launch
 *     start not recorded", a `provenance_conflict` note too included, and
 *     one that carries `provenance_conflict` otherwise latches it with
 *     "conflicting labels", recording the state the row was listed in; the
 *     latch's notice is posted once per episode;
 *   - the own row of a key recorded as retired with its mark set, read live
 *     other than `pending`, clears the key's entry, except for a key in
 *     `recordedKeys` (the keys this sweep records, `absentPersonaKeysOf`),
 * whose recording clears its mark instead.
 *
 * A row with another id latches no one, a row labelled P included. A
 * configured persona already latched when the sweep runs (`latchGateReadingOf`)
 * is held as well. Answers the set of such personas' keys;
 * the caller leaves its own row and every row labelled with it unkilled for the
 * whole pass (`startSweepLatchOf`). Makes no agent-director call. One line
 * per persona, after the act step's own lines:
 *
 * [slack] reconcileOrphans: <ref> latched from its own listed row instanceId=<id> (case=<case>) — its own row and every row labelled with it are left unkilled
 * [slack] reconcileOrphans: <ref> is latched (case=<case>) — its own row and every row labelled with it are left unkilled
 *
 * Never throws.
 */
function latchFromListedRows(
  rows: readonly SweepRow[],
  personasByKey: ReadonlyMap<string, Persona>,
  recordedKeys: ReadonlySet<string>,
): ReadonlySet<string> {
  const latched = new Set<string>()
  for (const row of rows) {
    // Failed persona reads carry no latch evidence. Unconfigured keys need
    // only light identity/state facts for the independent entry-clear rule.
    if (row.fullRowRead === 'failed' || row.fullRowRead === 'gone') continue
    const key = ownRowKeyOfRowId(row.instance_id)
    if (key === undefined) continue
    const persona = personasByKey.get(key)
    const ref = persona === undefined ? keyRef(key) : personaRef(persona)
    const at: OwnRowReadSite = persona === undefined ? START_SWEEP_LIST_SITE : { ...START_SWEEP_LIST_SITE, ref }
    const decision = actOnOwnRowRead(key, row, at, !recordedKeys.has(key))
    if (decision === undefined || latched.has(key)) continue
    latched.add(key)
    console.error(startSweepLatchedFromOwnRowLine(ref, row.instance_id, decision.latchCase))
  }
  for (const persona of personasByKey.values()) {
    if (latched.has(persona.key)) continue
    const reading = latchGateReadingOf(persona.key)
    if (reading === undefined) continue
    const ref = personaRef(persona)
    latched.add(persona.key)
    console.error(startSweepLatchedLine(ref, reading.latchCase))
  }
  return latched
}

/**
 * The start sweep's line for a persona latched from its own listed row
 * (`latchFromListedRows`), `ref` its
 * reference:
 *
 * [slack] reconcileOrphans: <ref> latched from its own listed row instanceId=<id> (case=<case>) — its own row and every row labelled with it are left unkilled
 *
 * Pure.
 */
export function startSweepLatchedFromOwnRowLine(ref: string, instanceId: string, latchCase: string): string {
  return `${SWEEP_LOG_PREFIX}: ${ref} latched from its own listed row instanceId=${instanceId} (case=${latchCase}) — its own row and every row labelled with it are left unkilled`
}

/**
 * The start sweep's line for a configured persona already latched when the
 * sweep runs (`latchFromListedRows`), `ref` its
 * reference:
 *
 * [slack] reconcileOrphans: <ref> is latched (case=<case>) — its own row and every row labelled with it are left unkilled
 *
 * Pure.
 */
export function startSweepLatchedLine(ref: string, latchCase: string): string {
  return `${SWEEP_LOG_PREFIX}: ${ref} is latched (case=${latchCase}) — its own row and every row labelled with it are left unkilled`
}

/**
 * The key of the persona whose latch leaves `row` unkilled at the start
 * sweep: the row's own key (`cscb_<key>`) when that
 * persona latched, else its `persona` label when that persona latched;
 * undefined when neither did. Pure; never throws.
 */
function startSweepLatchOf(row: SweepLightRow, latched: ReadonlySet<string>): string | undefined {
  const own = ownRowKeyOfRowId(row.instance_id)
  if (own !== undefined && latched.has(own)) return own
  const label = row.labels?.[PERSONA_LABEL_KEY]
  return typeof label === 'string' && latched.has(label) ? label : undefined
}

/**
 * The keys the start sweep records as retired: the
 * `persona` label value of each listed row, in any state, that names no
 * persona of `personasByKey` (the applied configuration), each once, in list
 * order. A pre-persona row (no `persona` label) gives no key. Pure; never
 * throws.
 */
function absentPersonaKeysOf(rows: readonly SweepLightRow[], personasByKey: ReadonlyMap<string, ConfiguredPersona>): string[] {
  const keys = new Set<string>()
  for (const row of rows) {
    const label = row.labels?.[PERSONA_LABEL_KEY]
    if (typeof label !== 'string' || label === '' || personasByKey.has(label)) continue
    keys.add(label)
  }
  return [...keys]
}


function recordAbsentPersonaKeys(keys: readonly string[]): number {
  if (keys.length === 0) return 0
  const store = retiredKeyStore
  if (store === undefined) {
    const named = keys.map((key) => JSON.stringify(renderLogMessageText(key))).join(', ')
    console.error(
      `${SWEEP_LOG_PREFIX}: no retired-key store is installed, so the keys of absent personas' rows are not recorded as retired: ${named}`,
    )
    return 0
  }
  try {
    store.record(keys.map((key) => ({ key, cause: RETIRED_KEY_CAUSE_ABSENT_AT_START })))
  } catch (err) {
    console.error(
      `${SWEEP_LOG_PREFIX}: recording the keys of absent personas' rows as retired failed: ${describeThrownValue(err)}; nothing is recorded`,
    )
    return 0
  }
  return keys.length
}

/**
 * The start sweep (amended by the contract,
 *), run by `main()` before any bring-up. It deletes no row: every
 * row is read, live strays are killed with the result checked, finished rows
 * are never killed, and pre-persona and absent-persona rows are kept and
 * never resumed until agent-director's `expire` removes them. In this order:
 *
 *   1. One `list` of every `service=cscb` row, in every state: the call
 * carries the service label only, with no state filter. A list failure records one `orphan-cleanup-list-failed`
 *      entry and returns at once: nothing is latched, recorded, cleared or
 *      killed, no findMissing run follows and no summary line is logged; the
 *      start pass goes on.
 *   2. The latch pass over the whole list, before any kill
 *      (`latchFromListedRows`): each row whose id is a key's own goes
 *      through the shared own-row read's act step at
 *      `START_SWEEP_LIST_SITE`, so a configured persona whose own row
 *      carries `provenance_conflict` or reads `pending` with no launch start
 *      latches, with one post per latch episode, after a restart too
 * , and a marked retired
 * key's row read live other than `pending` clears its entry,
 *      except for a key step 3 records. Such a persona, and one already
 *      latched when the sweep runs, has its own row and every row labelled
 *      with it left as they are for the whole pass, ahead of `sweepDecision`
 *      and the directory-broken deferral, a `cwd` or `config_dir` other
 * than the persona's included; those rows are
 *      counted in `leftForLatch`.
 *   3. One batch record, before the first kill, of the key of every listed
 *      row, in any state, labelled with a persona absent from
 *      `personaConfig`, with the cause `absent-at-start`
 * (`recordAbsentPersonaKeys`); the keys are
 *      counted in `recordedAsRetired`. A failed write leaves the file as it
 *      was, the store holds the keys in memory, and the sweep goes on.
 *      Then the listing's old-life holds (`beginStartSweepListingHolds`):
 *      applied own rows before the first kill, strays just before their
 *      own kill once their directory is read. Every eligible row
 *      listed live (`pending` included) whose key is recorded as retired
 *      without the "new life has begun" mark, a key just recorded included,
 *      holds its known `cwd`; applied own rows may be kept or left for a
 *      latch. A latched stray gets no get, and an eligible hold with unknown
 *      cwd reports that it could not start. A restart thus restores known
 *      holds apply step 1 began, including a kept same-key old life.
 *   4. Row by row in list order, of the rows step 2 left: a row with no
 * `persona` label (a pre-persona row) is a stray; a labelled row
 *      is a stray when `sweepDecision` sweeps it (an absent persona, an
 *      instance ID other than `cscb_<key>`, or a `cwd` other than its
 *      persona's working directory, by real path, `compareRowToPersona`),
 *      and is kept otherwise. A stray listed live (`AGENT_DIRECTOR_LIVE_STATES`,
 *      `pending` included) is killed with the result checked
 * (`killStartSweepRow`), a swept
 * `pending` row with no launch start included, with no wait;
 *      a stray listed finished gets no call and is kept. Every kill runs
 *      through the bounded retry with one pass budget for the whole pass, so
 * a wedged tmux delays the pass by at most one row's retries, on
 *      `clock` (the production clock unless the caller passes its own). No
 *      kill latches anything or arms a retry timer; an ENVIRONMENT or CONFIG
 * answer raises its outage only for a configured persona's row (design
 *      A3). Every row is kept, whatever its kill's outcome; a kill that did
 *      not succeed records `orphan-cleanup` and holds the row's `cwd` for
 * an old life (`beginStartSweepKillHold`), keeping the
 *      listing's hold when the row has one, and marks the hold kill-failed
 * when its tries decided the ordinary kill-failure alert.
 *   5. When at least one kill was made, one findMissing run over every row
 *      given a kill, whatever its outcome (`runStartSweepPostKillFindMissing`
 * ); a row in its `ids` ends its old-life hold.
 *   6. One summary line (`startSweepSummaryLine`): the rows killed, kept
 *      (with the failed kills as a sub-count), recorded as retired, and left
 *      unkilled for a latch.
 *
 * When a persona's working directory cannot be resolved to a real path (a
 * directory-broken persona), its rows whose `cwd` has no real
 * path either (or equals the configured path lexically) are kept, and one
 * line per persona says the check is deferred to its launch; a row whose
 * `cwd` resolves to an existing directory is still swept as `wrong cwd`:
 *
 *   [slack] reconcileOrphans: persona "<name>" (key=<key>) working_directory="<path>" cannot be resolved to a real path — keeping its rows; the cwd check is deferred to its launch
 *
 * A swept row gets one line saying why it is swept and whether it is killed:
 *
 * [slack] reconcileOrphans: sweeping row (<reason>) persona=<persona> instanceId=<id> state=<state>[ cwd=<cwd>] — <it is live, so it is killed; the row is kept|it is finished, so it is not killed (a finished row is never killed); the row is kept>
 *
 * A `channel` label left on a row by an older spawn plays no part.
 *
 * The stops. A kill whose `ErrInvalidFlags` re-check decides that the server
 * stops ends the sweep's agent-director calls: the kill is recorded as one a
 * shutdown stopped (its `orphan-cleanup` entry with no alert text, counted
 * kept and failed), no later row is killed and no findMissing run follows
 * `isShuttingDown`, the server's
 * shutdown query (with none, nothing counts as shutting down), is asked once
 * the `list` returns, before each row, as the bounded retry's keep-going
 * check (before each further try and read), when a between-try read returns
 * (before its entry clear or its CONFIG answer's raise), when a kill's tries
 * end (before its ENVIRONMENT or CONFIG answer's raise), before the
 * findMissing run, before its post-run `get`s, as each of those `get`s
 * settles (before its act step), and at the sweep's end, before its summary
 * Once it answers true the sweep makes no further
 * agent-director call (`kill`, a `status` read, `find-missing`, `get`) and
 * no further latch, record write, clear or outage raise, an answer that
 * arrives after it included; what it has done stands; a kill whose tries
 * were stopped keeps its `orphan-cleanup` entry with no alert text
 * (`startSweepStoppedKillLine`); the rows it left unkilled count as kept;
 * and it logs `START_SWEEP_SHUTDOWN_STOP_LINE` once, then its summary line.
 * Either way, a latched persona's rows still count as left for its latch.
 * Once the sweep has stopped it begins and marks no old-life hold.
 *
 * Each listed row is also a read of it for the old-life holds
 * (`noteOldLifeRowRead`): a row listed `ended` or `missing`
 * ends a hold on it, and a live row's `cwd` becomes its held directory. Holds
 * live in server memory, so this sweep is where a restart rebuilds the ones
 * still needed.
 *
 * Each applied persona's cscb_<key> row, live or finished, is first enriched
 * with one get. Other live strays get one only just before their kill when
 * a hold set needs their cwd. Kept pre-persona rows and strays swept without
 * holds get no get. Directory/session and latch metadata come only from Full
 * Rows, whose newer state is used; unconfigured keys' note-only logs are not read.
 * Failed or incomplete reads never authorize a cwd kill; vanished rows are
 * gone. Finished own rows retain their liveness-note handling and cwd comparisons.
 *
 * The sweep keeps one record per listed row (`SweepRowRecord`: the enriched
 * row, what it did with it, and its kill's result), from which its
 * counts and its findMissing run are taken.
 */
export async function reconcileOrphans(
  personaConfig: PersonaConfig,
  clock: KillRetryWait = KILL_RETRY_SYSTEM_CLOCK,
  isShuttingDown: () => boolean = () => false,
): Promise<OrphanReconcileResult> {
  if (isDryRun()) {
    console.error('[slack] dry-run: skipping orphan reconciliation')
    return emptySweepResult()
  }

  const client = getClient()
  const listedReads = new Map(personaConfig.personas.map(persona => [persona.key, beginRunningAgentRead(persona.key)]))
  let listed: SweepLightRow[]
  try {
    // the service label only, so every row in every state is listed.
    const r = await client.list({ label: [SERVICE_LABEL] })
    listed = r.spawns
    let observe = false
    try { observe = !isShuttingDown() } catch { /* a stopped sweep publishes nothing */ }
    if (observe) {
      for (const row of listed) {
        const ownKey = ownRowKeyOfRowId(row.instance_id)
        if (ownKey !== undefined && (listedReads.get(ownKey)?.current() ?? true)) {
          // A Light Row contributes identity, never legacy Full Row provenance.
          observeRunningAgentRow(ownKey, { instance_id: row.instance_id, agent: row.agent })
        }
      }
    }
  } catch (err) {
    const e = err instanceof AgentDirectorError ? err : new AgentDirectorError('list', 'UnknownError', String(err))
    recordStartupError(
      ORPHAN_CLEANUP_LIST_FAILED_LABEL,
      `failed to list spawns for orphan reconciliation: ${describeAgentDirectorFailure(e)}`,
    )
    return emptySweepResult()
  } finally {
    for (const read of listedReads.values()) read.finish()
  }

  const pass: SweepPass = {
    client,
    stop: { stopping: false, shutdownLogged: false },
    budget: createKillRetryPassBudget(),
    clock,
    isShuttingDown,
    holdUnavailableReported: new Set<string>(),
  }
  const records: SweepRowRecord[] = []

  const configuredByKey = new Map(personaConfig.personas.map(p => [p.key, p]))
  const personasByKey = new Map(personaConfig.personas.filter(isSupportedPersona).map(p => [p.key, p]))
  const refusedKeys = new Set(personaConfig.personas.filter(isRefusedPersona).map(p => p.key))
  const protectedIds = new Set([
    ...[...refusedKeys].map(personaInstanceId),
    ...listed.filter(row => startSweepLatchOf(row, refusedKeys) !== undefined).map(row => row.instance_id),
  ])
  for (const row of listed) if (protectedIds.has(row.instance_id)) records.push({ row, disposition: SWEEP_ROW_KEPT })
  const rows = await readStartSweepRows(pass, listed.filter(row => !protectedIds.has(row.instance_id)), personasByKey)

  // a shutdown begun by the time the list returns means no
  // latch, no record write and no kill; every row counts as kept.
  if (sweepStopsAtShutdown(pass)) {
    for (const row of rows) records.push({ row, disposition: SWEEP_ROW_KEPT })
    return endStartSweep(pass, records, 0)
  }

  // every latch and record decision is made over the
  // whole list before the first kill.
  const absentKeys = absentPersonaKeysOf(rows, configuredByKey)
  const latched = latchFromListedRows(rows, personasByKey, new Set(absentKeys))
  const recordedAsRetired = recordAbsentPersonaKeys(absentKeys)
  // Begin known persona holds after recording. Strays' listing holds begin
  // beside their lazy Full Row read just before their own kill. Kept latched
  // strays with an eligible hold report the unknown directory without a get.
  beginStartSweepListingHolds(pass, rows.filter((row) => row.fullRowRead !== undefined || startSweepLatchOf(row, latched) !== undefined))
  // then each listed row is a read of it, through the
  // one read entry: a finished one ends an old-life hold on it, and a live
  // one's state seeds the hold's first wait (so a row listed `pending` gets
  // its wait seeded `pending`, and rule applies) and its `cwd` is
  // the held directory.
  for (const row of rows) {
    noteOldLifeRowRead(
      row.instance_id,
      row.fullRowRead === 'gone' ? { kind: OLD_LIFE_ROW_READ_NO_ROW } : { kind: OLD_LIFE_ROW_READ_STATE, state: row.state, cwd: row.cwd },
      oldLifeReadName(START_SWEEP_LIST_SITE),
    )
  }

  const context: StartSweepRowContext = { latched, personasByKey, home: spawnHomeDir(), deferredLogged: new Set<string>() }
  for (const row of rows) {
    const record = await sweepListedRow(pass, row, context)
    records.push(record)
    // a kill that did not succeed holds the row's directory,
    // before the post-kill findMissing run, which can end the hold.
    beginStartSweepKillHold(pass, record)
  }

  // one findMissing run over every row given a kill.
  const killed = records.filter((record) => record.kill !== undefined)
  if (killed.length > 0 && !pass.stop.stopping && !sweepStopsAtShutdown(pass)) {
    await runStartSweepPostKillFindMissing(pass, killed, protectedIds)
  }
  return endStartSweep(pass, records, recordedAsRetired)
}

/**
 * The start sweep's listing holds (third start), begun after its batch
 * record: applied personas before the first kill, strays just before their
 * own kill once their Full Row has been read. Each
 * listed row in a live state (`AGENT_DIRECTOR_LIVE_STATES`, `pending`
 * included) whose `persona` label key the installed retired-key store answers
 * as recorded without the "new life has begun" mark (`retiredKeyReadingOf`,
 * a key this sweep has just recorded and one held only in memory included)
 * gets one hold on its known `cwd`, with the cause `start-sweep-listing` and the old
 * key `oldLifeKeyOf` gives (the label, or the instance id when the id is not
 * the label's `cscb_<key>`), whatever the sweep then does with the row: kill
 * it, keep an applied own row (a destructive modify's same-key old life whose
 * `cwd` matches its persona included) or leave an applied own row for a latch.
 * A latched stray gets no get; an eligible hold with unknown cwd reports that
 * it could not start. It restores after a restart
 * the hold apply step 1 began. A row whose kill then succeeds keeps the hold
 * until a read shows it finished (the post-kill findMissing run usually
 * does). A finished row, a row with no `persona` label, and a row whose key is
 * not recorded, or recorded with its mark set, get none. Nothing begins once
 * the sweep has stopped (`sweepStopped`), or with no hold set installed.
 * Each hold's begin line is the hold set's. Never throws.
 */
function beginStartSweepListingHolds(pass: SweepPass, rows: readonly SweepRow[]): void {
  const holds = oldLifeHolds
  if (holds === undefined || sweepStopped(pass)) return
  for (const row of rows) {
    try {
      if (!AGENT_DIRECTOR_LIVE_STATES.has(row.state)) continue
      if (row.fullRowRead === 'gone') continue
      const label = row.labels?.[PERSONA_LABEL_KEY]
      if (typeof label !== 'string' || label === '') continue
      const reading = retiredKeyReadingOf(label)
      if (!reading.recorded || reading.marked) continue
      if (typeof row.cwd !== 'string' || row.cwd === '') {
        reportStartSweepHoldUnavailable(pass, row.instance_id)
        continue
      }
      holds.begin({
        instanceId: row.instance_id,
        oldKey: oldLifeKeyOf(row.instance_id, label),
        directory: row.cwd,
        cause: OLD_LIFE_HOLD_CAUSE_START_SWEEP_LISTING,
      })
      noteOldLifeHoldSession(row.instance_id, row.tmux_session_name)
    } catch (err) {
      // Not reached (the hold set and the reading never throw).
      console.error(`${SWEEP_LOG_PREFIX}: beginning the old-life hold of instanceId=${row.instance_id} failed: ${describeThrownValue(err)}`)
    }
  }
}

/**
 * The start sweep's kill hold for one row's record (second
 * start): a row given a kill that did not succeed
 * (`SWEEP_ROW_KILL_FAILED`: every non-success class, CONFLICT and UNUSABLE
 * NAME included) holds its `cwd`, with the cause
 * `start-sweep-kill-not-succeeded` and the old key `oldLifeKeyOf` gives (the
 * `persona` label key, or the instance id for a pre-persona row and a row
 * whose id is not the label's `cscb_<key>`): an absent persona's row, a live
 * pre-persona row, a row swept for its instance id and one swept for its
 * `cwd` alike. A row that already has a hold (the listing's) keeps that one
 * hold. Either way the hold is marked kill-failed when the kill's tries
 * decided the ordinary kill-failure alert (`markOldLifeHoldKillFailed`
 * ). A kill that succeeded begins nothing and marks nothing.
 * Nothing begins or is marked once the sweep has stopped (`sweepStopped`: a
 * shutdown, or a version re-check's stop), or with no hold set installed.
 * Never throws.
 */
function beginStartSweepKillHold(pass: SweepPass, record: SweepRowRecord): void {
  const holds = oldLifeHolds
  if (holds === undefined || record.disposition !== SWEEP_ROW_KILL_FAILED || record.kill === undefined) return
  if (sweepStopped(pass)) return
  const { row } = record
  const id = row.instance_id
  try {
    if (holds.holdOf(id) === undefined) {
      if (typeof row.cwd !== 'string' || row.cwd === '') {
        reportStartSweepHoldUnavailable(pass, id)
        return
      }
      holds.begin({
        instanceId: id,
        oldKey: oldLifeKeyOf(id, row.labels?.[PERSONA_LABEL_KEY]),
        directory: row.cwd,
        cause: OLD_LIFE_HOLD_CAUSE_START_SWEEP_KILL,
      })
    }
    noteOldLifeHoldSession(id, row.tmux_session_name)
  } catch (err) {
    // Not reached (the hold set never throws).
    console.error(`${SWEEP_LOG_PREFIX}: beginning the old-life hold of instanceId=${id} failed: ${describeThrownValue(err)}`)
    return
  }
  markOldLifeHoldKillFailed(id, record.kill)
}

/**
 * Keep the tmux session the start sweep's listing names for held row
 * `instanceId`, when it is a non-empty string and
 * the row is held: the session a wait's kill-failure alert names until a
 * `get` of the row reads one (`oldLifeWaitSession`). A session already kept
 * for the hold stays. Never throws.
 */
function noteOldLifeHoldSession(instanceId: string, session: unknown): void {
  try {
    if (typeof session !== 'string' || session === '' || oldLifeSessionNames.has(instanceId)) return
    if (oldLifeHolds?.holdOf(instanceId) === undefined) return
    oldLifeSessionNames.set(instanceId, session)
  } catch {
    /* not reached (the hold set never throws); the alert names no session then */
  }
}

/** What the start sweep decides each listed row by, once its latch pass is done. */
interface StartSweepRowContext {
  /** The personas whose rows are left for their latch (`latchFromListedRows`). */
  readonly latched: ReadonlySet<string>
  /** The applied configuration's personas by key. */
  readonly personasByKey: ReadonlyMap<string, Persona>
  /** The home directory `compareRowToPersona` resolves `~` against. */
  readonly home: string
  /** The directory-broken personas whose deferral line has been logged. */
  readonly deferredLogged: Set<string>
}

/**
 * The start sweep's step 4 for one listed row (`reconcileOrphans`): its
 * record. A row whose persona latched is left for the latch; after a stop
 * (a version re-check's, or a shutdown begun, `sweepStopsAtShutdown`) a row
 * is kept with no call; a row `sweepDecision` keeps or defers is kept; a
 * stray listed finished is kept with no call; a stray listed live is killed
 * (`killStartSweepRow`) and kept, counted killed when the kill's success
 * stands. Never throws.
 */
async function sweepListedRow(pass: SweepPass, row: SweepRow, context: StartSweepRowContext): Promise<SweepRowRecord> {
  if (row.fullRowRead === 'gone') return { row, disposition: SWEEP_ROW_KEPT }
  // a latched persona's rows are left as they are.
  if (startSweepLatchOf(row, context.latched) !== undefined) return { row, disposition: SWEEP_ROW_LEFT_FOR_LATCH }
  // after a stop the sweep makes no further call.
  if (pass.stop.stopping || sweepStopsAtShutdown(pass)) return { row, disposition: SWEEP_ROW_KEPT }
  // After the latch pass, any unread live row is a stray on light facts.
  // Its Full Row is needed only if the imminent kill can need a directory hold.
  if (row.fullRowRead === undefined && AGENT_DIRECTOR_LIVE_STATES.has(row.state) && oldLifeHolds !== undefined) {
    row = await readStartSweepRow(pass, row)
    if (sweepStopped(pass)) return { row, disposition: SWEEP_ROW_KEPT }
    beginStartSweepListingHolds(pass, [row])
    noteOldLifeRowRead(
      row.instance_id,
      row.fullRowRead === 'gone' ? { kind: OLD_LIFE_ROW_READ_NO_ROW } : { kind: OLD_LIFE_ROW_READ_STATE, state: row.state, cwd: row.cwd },
      oldLifeReadName(START_SWEEP_LIST_SITE),
    )
    if (row.fullRowRead === 'gone') return { row, disposition: SWEEP_ROW_KEPT }
  }
  const live = AGENT_DIRECTOR_LIVE_STATES.has(row.state)
  const personaLabel = row.labels?.[PERSONA_LABEL_KEY]
  let target: StartSweepKillTarget = {}
  if (personaLabel) {
    const persona = context.personasByKey.get(personaLabel)
    const decision = sweepDecision(row, persona, context.home)
    if (decision.action === 'keep') return { row, disposition: SWEEP_ROW_KEPT }
    if (decision.action === 'deferred') {
      const deferred = decision.persona
      if (!context.deferredLogged.has(deferred.key)) {
        context.deferredLogged.add(deferred.key)
        console.error(
          `${SWEEP_LOG_PREFIX}: persona ${personaRef(deferred)} working_directory="${deferred.working_directory}" ` +
            'cannot be resolved to a real path — keeping its rows; the cwd check is deferred to its launch',
        )
      }
      return { row, disposition: SWEEP_ROW_KEPT }
    }
    // The persona reference when the persona exists, else the raw label value.
    const displayPersona = persona ? personaRef(persona) : personaLabel
    console.error(
      startSweepSweepingRowLine({
        reason: decision.reason,
        persona: displayPersona,
        instanceId: row.instance_id,
        state: row.state,
        ...(decision.reason === 'wrong cwd' ? { cwd: row.cwd } : {}),
        live,
      }),
    )
    target = persona ? { persona: displayPersona, configuredKey: persona.key } : { persona: displayPersona }
  }
  // a finished row is never killed.
  if (!live) return { row, disposition: SWEEP_ROW_KEPT }
  const kill = await killStartSweepRow(pass, row, target)
  return { row, disposition: killLetsNextStepRun(kill.outcome) ? SWEEP_ROW_KILLED : SWEEP_ROW_KILL_FAILED, kill }
}

/**
 * The start sweep's end: when no version re-check stopped
 * the sweep and the server has begun shutting down by now, its one stop line
 * (`sweepStopsAtShutdown`, logged once per sweep: a shutdown begun during a
 * findMissing run that then failed, or during its post-run `get`s, is logged
 * here); then its counts over `records`, logged as its one summary line
 * (`startSweepSummaryLine`).
 */
function endStartSweep(pass: SweepPass, records: readonly SweepRowRecord[], recordedAsRetired: number): OrphanReconcileResult {
  if (!pass.stop.stopping) sweepStopsAtShutdown(pass)
  const result = sweepResultOf(records, recordedAsRetired)
  console.error(startSweepSummaryLine(result))
  return result
}

// ---------------------------------------------------------------------------
// startupSessionManager — iterate personas and dispatch per persona
// ---------------------------------------------------------------------------

/**
 * What `startupSessionManager` needs to run steps 1–3 of the bring-up
 * procedure for each persona: the bring-up controller
 * (`createPersonaBringUpController`), which gives each persona its outcome and
 * runs its retries on the persona's own timers. The applied set is supplied
 * here; the launch (step 4) at start is `spawnForPersona`.
 */
export type StartupBringUpDeps = Pick<PersonaBringUpController, 'bringUp'>

/**
 * A start launch the launch pool did not start because the server had begun
 * shutting down: no agent-director call was made for it.
 * Its own per-persona outcome, counted in no summary count and never failed.
 */
export const NOT_LAUNCHED_FOR_SHUTDOWN = 'not-launched-shutdown'

/**
 * One persona's start outcome: a spawn outcome; not brought up (steps 1–3:
 * `broken` or `retrying`) with its causes, a launch still waiting in
 * the background for its `working` row to settle when the pass returned; or
 * a launch the pool did not start because a shutdown had begun
 * (`NOT_LAUNCHED_FOR_SHUTDOWN`).
 */
export type StartupPersonaOutcome =
  | { key: string; action: SpawnPersonaResult['action'] }
  | {
    key: string
    action: 'not-brought-up'
    outcome: Exclude<PersonaBringUpOutcome, 'up'>
    failures: PersonaBringUpFailure[]
  }
  | { key: string; action: 'waiting-in-background' }
  | { key: string; action: typeof NOT_LAUNCHED_FOR_SHUTDOWN }

/** a start launch parked while it waits for a `working` row to settle. */
const WAITING_IN_BACKGROUND = 'waiting-in-background'

/** A start launch's result as the start pass sees it. */
type StartLaunchResult = SpawnPersonaResult | typeof WAITING_IN_BACKGROUND | typeof NOT_LAUNCHED_FOR_SHUTDOWN

export interface StartupSessionManagerResult {
  /**
   * Launches that left the persona's session running: `spawned`,
   * `fresh-retired`, `resumed`, `reconnected`, `not-reconnected`, `no-op`
   * and the two amnesia results. Never a `reconnect-disabled`, `latched`,
   * `retrying`, `sequence-waiting` or `held` launch.
   */
  succeeded: number
  /**
   * Failed launches (`failed`), and launches that threw. Never a
   * `reconnect-disabled`, `latched`, `retrying`, `sequence-waiting` or `held` launch.
   */
  failed: number
  /**
   * Personas not brought up at start: `broken` or `retrying` after steps 1–3
   * (credentials, working directory, Slack). Not launched by the start and
   * not counted as a failed spawn; a `retrying` persona is launched later
   * from its own retry, outside the pool.
   */
  notBroughtUp: number
  /** Per-outcome counts; notReconnected also includes uncounted reconnect-disabled results. */
  resumed: number
  /**
   * Clean fresh spawns (no prior row / no resume attempted). A retired key's
   * reuse that began its new life is counted in `freshRetired`, never here
 *
   */
  freshSpawned: number
  /** Legacy outcome count retained for summary compatibility; production no longer infers history loss. */
  freshAfterAmnesia: number
  /** fresh spawns that REPLACED a resume after ErrJsonlMissing amnesia
   *  where diagnosis was INCONCLUSIVE — we could not determine whether prior
   *  history was destroyed. Kept apart from freshAfterAmnesia so the operator
   *  can distinguish known-cause amnesia from undiagnosable amnesia. */
  freshAfterInconclusiveAmnesia: number
  /** `/mcp reconnect` typed into a live session. */
  reconnected: number
  /**
   * `not-reconnected` launches (a live session left without reconnect after
   * its working-row wait), plus `reconnect-disabled` launches. Only the former
   * count in `succeeded`, as when they were reported as reconnected.
   */
  notReconnected: number
  noop: number
  /**
   * `latched` launches: a CONFLICT, an unusable recorded
   * name or a launch with no recorded start latched the persona, or it was
   * latched already. Counted in neither `succeeded` nor `failed`.
   */
  latched: number
  /**
   * `retrying` launches, handed to the persona's retry timer
   * (an UNAVAILABLE, ENVIRONMENT, CONFIG or UNCLASSIFIED outcome, a launch
   * timeout included; a reuse's second `ErrInstanceIdCollision`
   * lost race; a `transient` reconnect). Counted in neither `succeeded` nor
   * `failed`. A persona the bring-up controller holds `retrying`, a
   * `deferred` launch included, is counted under `notBroughtUp`, never here.
   */
  retrying: number
  /**
   * `sequence-waiting` launches, held for the persona's
   * live-row sequence or an old-life hold. Counted in neither `succeeded`
   * nor `failed`.
   */
  sequenceWaiting: number
  /**
   * `held` launches, the persona held on
   * `ErrInvalidFlags`. Counted in neither `succeeded` nor `failed`.
   */
  held: number
  /**
   * `fresh-retired` launches, a retired key's reuse
   * that began its new life. Counted in `succeeded` too, never in
   * `freshSpawned`.
   */
  freshRetired: number
  /**
   * launches still waiting in the background for a `working` row to
   * settle when the pass returned; counted in no other field. Each stays in
   * flight (`isLaunchInFlight`) until it settles, and its outcome is logged
   * then; it is counted in none of the summary's counts.
   */
  waitingInBackground: number
  /** One outcome per persona, by key. */
  perPersona: StartupPersonaOutcome[]
}

/** The counts the start summary line reports (`startupSummaryLine`). */
export type StartupSummaryCounts = Omit<StartupSessionManagerResult, 'perPersona' | 'succeeded' | 'waitingInBackground'>

/**
 * The start summary line's ending, from `failed` on,
 * lives in the import-free `startup-summary-ending.ts`, so the /ci-live
 * checks can build their expected endings from it; re-exported here
 * unchanged.
 */
export { startupSummaryEnding, type StartupSummaryEndingCounts }

/**
 * `startupSessionManager`'s one summary line for a pass over `personaCount`
 * personas: the per-outcome counts up
 * to `not reconnected`, then five counts
 * (`startupSummaryEnding`). Each launch is counted once, in its own count.
 */
export function startupSummaryLine(personaCount: number, counts: StartupSummaryCounts): string {
  return (
    `[slack] startupSessionManager: complete — ${personaCount} persona(s): ${counts.resumed} resumed, ` +
    `${counts.freshSpawned} fresh-spawned, ${counts.freshAfterAmnesia} fresh-after-amnesia, ` +
    `${counts.freshAfterInconclusiveAmnesia} fresh-after-inconclusive-amnesia, ` +
    `${counts.reconnected} reconnected, ${counts.noop} no-op, ${startupSummaryEnding(counts)}`
  )
}

/**
 * The start pass's one line for a launch its launch pool did not start
 * because the server had begun shutting down.
 */
export function startLaunchNotStartedForShutdownLine(ref: string): string {
  return `[slack] startupSessionManager: not launching ${ref} — the server has begun shutting down; no agent-director call, counted in no summary count`
}

/**
 * On server startup, bring every applied persona up once — a persona listed
 * in several channels still gets exactly one bring-up and one spawn.
 *
 * With `options.bringUp` (the server always passes its bring-up controller)
 * each persona goes through the procedure, in order: the local
 * credentials check (skipped in dry run), the working-directory check, Slack
 * validation and connection (the controller's `bringUp`, which also logs the
 * persona's `persona-start` line), then the launch (`spawnForPersona`). The
 * launch is step 4 "(4) launch, which waits
 * while an old life that may still be running holds the persona's working
 * directory; the persona is retried on its
 * UNAVAILABLE retry timer until that wait ends."
 * `spawnForPersona`'s old-life gate makes that wait: a persona whose working
 * directory such a hold holds (one on its own row excepted) makes no
 * agent-director call, starts the hold's wait, has its retry timer armed and
 * answers `sequence-waiting`, counted under "waiting on a live-row sequence"
 * it is `up`, its Slack connection serving. Steps
 * 1–3 run for every persona at once, so no persona's Slack connection waits
 * behind another persona's launch; only the launches share a pool of at most
 * `concurrency` (default 3), taken in the order the personas become ready. The
 * pass returns once every persona has an outcome and every `up` persona's
 * launch has settled or is waiting for a `working` row: a `broken` or
 * `retrying` persona is not brought up and never takes a pool slot (its
 * retries run on its own timers, and a retry that succeeds launches it from
 * there). It is counted apart from spawn outcomes, records no startup error,
 * posts no notice and is not a failed spawn. Without `options.bringUp` each
 * persona is launched directly (steps 1–3 skipped), in config order through
 * the same pool; only unit tests of the launch ladder call it that way.
 *
 * one stuck persona must not hold up the others. A launch whose
 * collision ladder starts waiting for a `working` row to settle
 * (`waitForWaitingAndReconnect`, up to `WAIT_FOR_WAITING_TIMEOUT_MS`) is
 * parked: the pass stops waiting for it and frees its pool slot, and the
 * launch goes on in the background. It is reported as `waiting-in-background`
 * (`waitingInBackground`), stays in flight until it settles (so the health
 * check skips it, a restart joins it and a teardown waits for it, as for any
 * launch in flight), and its outcome is logged when it settles. So the health
 * check and the reload detection tick, which start once the pass returns, are
 * not held up by one persona's wait (keeps its intent: every
 * persona's bring-up has read its credentials by then).
 *
 * a shutdown stops the pass's launches. With
 * `options.isShuttingDown` (the server passes a query reading its
 * `shuttingDown` flag live), the launch pool asks it right before starting
 * each launch; once it answers true (a throw counts as true) no queued
 * launch starts: each is recorded `not-launched-shutdown` with one line
 * (`startLaunchNotStartedForShutdownLine`) and no agent-director call, is
 * counted in no summary count and never failed, and the pass still
 * resolves. A launch already running is not interrupted. Steps 1–3 are not
 * affected. Without the option every launch runs.
 *
 * every launch result is counted once, in its own count:
 * `latched`, `retrying`, `sequence-waiting`, `held` and `fresh-retired` each
 * have their own (`fresh-retired` in `succeeded` too, never `freshSpawned`;
 * the other four in neither `succeeded` nor `failed`). A `deferred` launch is
 * counted under `notBroughtUp`, as the bring-up controller's `retrying` is.
 * A `reconnect-disabled` launch is counted under `notReconnected`, in neither
 * `succeeded` nor `failed`.
 * The one summary line is `startupSummaryLine`'s.
 *
 * Per-persona launch failures are logged and recorded in startup-errors.log
 * but never crash the server.
 */
export async function startupSessionManager(
  config: PersonaConfig,
  options?: { concurrency?: number; bringUp?: StartupBringUpDeps; isShuttingDown?: () => boolean },
): Promise<StartupSessionManagerResult> {
  const personas = config.personas.filter(isSupportedPersona)
  const concurrency = options?.concurrency ?? 3

  console.error(
    `[slack] startupSessionManager: ${personas.length} persona(s), concurrency=${concurrency}`,
  )

  const perPersona: StartupPersonaOutcome[] = []
  const bringUp = options?.bringUp
  const launchSlot = createLaunchPool(Math.max(1, concurrency), options?.isShuttingDown)
  let succeeded = 0
  let failed = 0
  let notBroughtUp = 0
  let resumed = 0
  let freshSpawned = 0
  let freshAfterAmnesia = 0
  let freshAfterInconclusiveAmnesia = 0
  let reconnected = 0
  let notReconnected = 0
  let noop = 0
  let latched = 0
  let retrying = 0
  let sequenceWaiting = 0
  let held = 0
  let freshRetired = 0
  let waitingInBackground = 0

  /** Count one launch result once, in its own count: every action is named. */
  function tally(action: SpawnPersonaResult['action']): void {
    switch (action) {
      case 'failed':
        failed++
        break
      case 'spawned':
        freshSpawned++
        succeeded++
        break
      case 'resumed':
        resumed++
        succeeded++
        break
      case 'not-reconnected':
        notReconnected++
        succeeded++
        break
      case SPAWN_ACTION_RECONNECT_DISABLED:
      case SPAWN_ACTION_PROFILE_SKIPPED:
        notReconnected++
        break
      case 'fresh-after-amnesia':
        freshAfterAmnesia++
        succeeded++
        break
      case 'fresh-after-inconclusive-amnesia':
        freshAfterInconclusiveAmnesia++
        succeeded++
        break
      case 'reconnected':
        reconnected++
        succeeded++
        break
      case 'no-op':
        noop++
        succeeded++
        break
      case SPAWN_ACTION_FRESH_RETIRED:
        // a retired key's reuse that began its new
        // life started its persona, but is not an ordinary fresh spawn.
        freshRetired++
        succeeded++
        break
      case 'latched':
        // neither failed nor succeeded.
        latched++
        break
      case SPAWN_ACTION_RETRYING:
        // handed to the retry timer; neither failed
        // nor succeeded.
        retrying++
        break
      case 'sequence-waiting':
        // held for a live-row sequence or an
        // old-life hold; neither failed nor succeeded.
        sequenceWaiting++
        break
      case 'held':
        // held on ErrInvalidFlags; neither failed
        // nor succeeded.
        held++
        break
      case 'deferred':
        // the bring-up controller holds it
        // retrying, so it is not brought up, never `retrying`.
        notBroughtUp++
        break
      default: {
        const unknown: never = action
        console.error(`[slack] startupSessionManager: unknown launch result action ${String(unknown)} — counted in no count`)
        break
      }
    }
  }

  /**
   * Steps 1–3 (with `bringUp`, outside the pool), then step 4 through the
   * launch pool; the launch alone without `bringUp`. Undefined when not
   * brought up (recorded here). `waiting-in-background` once the launch
   * waits for a `working` row: its pool slot is freed then.
   * `not-launched-shutdown` when the pool did not start it.
   */
  async function launchPersona(persona: Persona): Promise<StartLaunchResult | undefined> {
    if (bringUp) {
      const started = await bringUp.bringUp(persona, config.personas)
      if (started.outcome !== 'up') {
        perPersona.push({ key: persona.key, action: 'not-brought-up', outcome: started.outcome, failures: started.failures })
        notBroughtUp++
        return undefined
      }
    }
    return launchSlot(() => launchOrPark(persona, config))
  }

  async function processPersona(persona: Persona): Promise<void> {
    try {
      const result = await launchPersona(persona)
      if (result === undefined) return
      if (result === WAITING_IN_BACKGROUND) {
        perPersona.push({ key: persona.key, action: WAITING_IN_BACKGROUND })
        waitingInBackground++
        return
      }
      if (result === NOT_LAUNCHED_FOR_SHUTDOWN) {
        // no launch once a shutdown has begun; counted in no count.
        console.error(startLaunchNotStartedForShutdownLine(personaRef(persona)))
        perPersona.push({ key: persona.key, action: NOT_LAUNCHED_FOR_SHUTDOWN })
        return
      }
      if (result.action === 'deferred') {
        // its claude_config_dir cannot be resolved; the bring-up
        // controller holds it retrying and launches it once it resolves.
        const failures = result.deferredBy === undefined ? [] : [result.deferredBy]
        perPersona.push({ key: persona.key, action: 'not-brought-up', outcome: 'retrying', failures })
      } else {
        perPersona.push({ key: persona.key, action: result.action })
      }
      tally(result.action)
    } catch (err) {
      const ref = personaRef(persona)
      // Token-safe: the launch covers the persona's Slack bring-up, so the
      // thrown value's message can carry secrets. Only the describer's output
      // (type, code, message through `redactSlackLogText`, frames) reaches
      // the log and startup-errors.log.
      const cause = describeThrownValue(err)
      console.error(`[slack] startupSessionManager: unexpected error for ${ref}: ${cause}`)
      recordStartupError(STARTUP_ERROR_SPAWN_FAILED, `unexpected error spawning ${ref}: ${cause}`)
      perPersona.push({ key: persona.key, action: 'failed' })
      failed++
    }
  }

  await Promise.all(personas.map((persona) => processPersona(persona)))

  const counts: StartupSummaryCounts = {
    failed,
    notBroughtUp,
    resumed,
    freshSpawned,
    freshAfterAmnesia,
    freshAfterInconclusiveAmnesia,
    reconnected,
    notReconnected,
    noop,
    latched,
    retrying,
    sequenceWaiting,
    held,
    freshRetired,
  }
  // honest breakdown. A fresh-spawn that replaced a resume because
  // the transcript was missing is reported separately and never folded into a
  // generic "ok". splits that amnesia into DIAGNOSED (fresh-after-amnesia:
  // we know whether history was lost) vs UNDIAGNOSABLE
  // (fresh-after-inconclusive-amnesia: we could not tell). a session
  // left running but not reconnected has its own bucket after `not brought
  // up`five counts follow it.
  console.error(startupSummaryLine(personas.length, counts))
  if (freshAfterAmnesia > 0) {
    // Loud, grep-friendly signal that some personas lost their resume target.
    // Per-persona AD reference facts were already emitted by diagnoseJsonlMissing.
    console.error(
      `[slack] startupSessionManager: ${freshAfterAmnesia} persona(s) were fresh-spawned after ErrJsonlMissing ` +
        `(transcript could not be resumed) — see per-persona "ErrJsonlMissing diagnostic" lines above.`,
    )
  }
  if (freshAfterInconclusiveAmnesia > 0) {
    // a separate, louder signal — these personas were fresh-spawned but
    // agent-director reported an unavailable resume transcript. Actual history
    // loss is unverified. Each was recorded to
    // startup-errors as JSONL_DIAGNOSIS_INCONCLUSIVE_ENTRY_CLASS.
    console.error(
      `[slack] startupSessionManager: ${freshAfterInconclusiveAmnesia} persona(s) were fresh-spawned after ` +
        `ErrJsonlMissing WITHOUT a conclusive diagnosis — could NOT determine whether conversation history was ` +
        `lost. See per-persona "ErrJsonlMissing diagnostic ... INCONCLUSIVE" lines and the ` +
        `'${JSONL_DIAGNOSIS_INCONCLUSIVE_ENTRY_CLASS}' startup errors above.`,
    )
  }
  if (waitingInBackground > 0) {
    console.error(
      `[slack] startupSessionManager: ${waitingInBackground} persona(s) still waiting in the background for a working row ` +
        `to settle — not counted above; each logs its outcome when it settles`,
    )
  }

  return {
    succeeded,
    ...counts,
    waitingInBackground,
    perPersona,
  }
}

/**
 * one start launch, or `waiting-in-background` as soon as its
 * collision ladder starts waiting for a `working` row to settle. From then on
 * the launch goes on in the background, in flight until it settles, and
 * `followParkedLaunch` logs its outcome. A launch that rejects before that
 * rejects here, as before.
 */
async function launchOrPark(persona: Persona, config: PersonaConfig): Promise<StartLaunchResult> {
  let park: () => void = () => {}
  const parked = new Promise<typeof WAITING_IN_BACKGROUND>((resolve) => {
    park = () => resolve(WAITING_IN_BACKGROUND)
  })
  const launch = spawnForPersona(persona, config, true, { onWorkingRowWait: () => park() })
  const first = await Promise.race([launch, parked])
  if (first === WAITING_IN_BACKGROUND) followParkedLaunch(persona, launch)
  return first
}

/**
 * log that the start pass goes on without a parked launch, and its
 * outcome once it settles: its `SpawnPersonaResult` action, so `reconnected`
 * only when `/mcp reconnect` was typed and `not-reconnected` when the wait
 * gave up with the session alive (the wait's own line says what happens
 * next). A rejection is logged and recorded as the start pass records one;
 * never rethrown.
 */
function followParkedLaunch(persona: Persona, launch: Promise<SpawnPersonaResult>): void {
  const ref = personaRef(persona)
  console.error(
    `[slack] startupSessionManager: ${ref} is waiting for its working row to settle — the start pass goes on without it; its launch stays in flight in the background`,
  )
  launch.then(
    (result) => console.error(`[slack] startupSessionManager: background launch for ${ref} settled: ${result.action}`),
    (err: unknown) => {
      // Token-safe, as in the start pass: only the describer's output.
      const cause = describeThrownValue(err)
      console.error(`[slack] startupSessionManager: unexpected error in the background launch for ${ref}: ${cause}`)
      recordStartupError(STARTUP_ERROR_SPAWN_FAILED, `unexpected error spawning ${ref}: ${cause}`)
    },
  )
}

/**
 * A first-in, first-out pool: `run(task)` starts `task` once fewer than
 * `size` tasks are running, in the order `run` was called, and settles with
 * its result.
 *
 * `isShuttingDown`, when given, is asked right before each
 * task would start (one arriving while a slot is free, and a queued one when
 * a slot frees). Once it answers true (a throw counts as true) the task is
 * not started and `run` settles with `NOT_LAUNCHED_FOR_SHUTDOWN`; the slot
 * passes on at once, so the waiting queue drains and every queued caller
 * settles. A task already running is not interrupted. Without it every task
 * starts.
 */
function createLaunchPool(
  size: number,
  isShuttingDown?: () => boolean,
): <T>(task: () => Promise<T>) => Promise<T | typeof NOT_LAUNCHED_FOR_SHUTDOWN> {
  let running = 0
  const waiting: Array<() => void> = []
  const shuttingDown = (): boolean => {
    if (isShuttingDown === undefined) return false
    try {
      return isShuttingDown() === true
    } catch {
      return true
    }
  }
  return async <T>(task: () => Promise<T>): Promise<T | typeof NOT_LAUNCHED_FOR_SHUTDOWN> => {
    if (running >= size) await new Promise<void>((resolve) => waiting.push(resolve))
    else running++
    try {
      if (shuttingDown()) return NOT_LAUNCHED_FOR_SHUTDOWN
      return await task()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}

// ---------------------------------------------------------------------------
// launchSession — restart.ts adapter
// ---------------------------------------------------------------------------

/**
 * Restart-adapter shim for restart.ts (`RestartDeps.launchSession`): launch
 * the applied persona with this key. Runs step 4 of the start procedure only:
 * a restart never repeats the credentials, working-directory or Slack steps.
 *
 * `options.canLaunch` (the server passes `createPersonaRelaunchGate`) is
 * asked first, before the persona is looked up: when it answers false — the
 * persona is not up (its Slack connection is not serving, or its bring-up is
 * broken or retrying) or its key is no longer applied —
 * nothing is launched and the result is `'skipped'`, which restart.ts counts
 * as neither a success nor a failure. Asking it first keeps a key a
 * confirmed apply removed from counting as a failure. restart.ts asks the
 * same gate before any kill or reconnect; this check covers a flip in
 * between.
 *
 * Returns `LAUNCH_RESUMED_UNREPORTED` for `resumed`: the launch's
 * result is handed to its record (`countResumeWhenSettled`), counted once its
 * row reports in (a success) or ends before it does (a counted failure), so
 * restart.ts records nothing for it now.
 *
 * Returns true on any other non-failed action (spawned / fresh-retired /
 * reconnected / not-reconnected / no-op; a retired key's reuse
 * that began its new life is a success as `spawned` is; `not-reconnected` counts as it did when it
 * was reported as `reconnected`, so counting is unchanged), false on
 * `failed` or when no applied persona has the key,
 * `'skipped'` for `deferred` (its claude_config_dir cannot be
 * resolved; nothing was launched and its row is kept), for `latched` (
 * the persona is latched, or latched at this launch;
 * nothing more was launched, and the latch stops its retry timer), for
 * `held` (the persona is held on `ErrInvalidFlags`,
 * or held at this launch; nothing more was launched, and the hold stops its
 * retry timer), for `reconnect-disabled` (this reconnect's retry owner was
 * retired, so no success, failure or competing retry is recorded), and for a `failed`
 * marked `stopping` (the version re-check of a resume or of the launch wait's
 * evidence read decided the stop), which
 * count toward no failure or cap, and `'refused'` for `retrying` (
 * its retry timer owns the persona) and for
 * `sequence-waiting` (the persona's live-row
 * sequence runs or an old-life hold holds), never `'skipped'`, which would
 * stop the retry timer; the restart path never counts either. The richer `SpawnPersonaResult` is collapsed here
 * because the restart subsystem only cares about did-it-relaunch.
 *
 * Inside the latch re-check's run of the restart path's decision, a `failed` result while the persona is still latched
 * (`isInsideLatchRecheck`: an UNAVAILABLE, ENVIRONMENT, UNCLASSIFIED or
 * CONFIG answer; a definite answer clears the latch before its class
 * handling) gave no information: it answers `'skipped'`, never false, and
 * revokes the run's permit (`revokeLatchRecheckRunPermit`), so the run ends
 * latched, counts nothing and is not cleared after it.
 *
 * `options.deadEvidence` is the escalate-dead verdict the restart path's
 * relaunch carries, handed to `spawnForPersona` unchanged;
 * absent, the launch is as it always was.
 */
export async function launchSession(
  key: string,
  config: PersonaConfig,
  options?: { canLaunch?: (key: string) => boolean; deadEvidence?: CarriedDeadEvidence },
): Promise<LaunchSessionResult> {
  if (options?.canLaunch && !options.canLaunch(key)) return 'skipped'
  const persona = config.personas.find((p) => p.key === key)
  if (!persona) return false
  if (!isSupportedPersona(persona) || !personaEligibleNow(key)) return 'skipped'
  const result = await spawnForPersona(persona, config, false, undefined, options?.deadEvidence)
  if (!personaEligibleNow(key)) return 'skipped'
  // A latched or held persona, or a retired reconnect attempt, records
  // nothing and cannot rearm a competing retry timer.
  if (result.action === 'deferred' || result.action === 'latched' || result.action === 'held' || result.action === SPAWN_ACTION_RECONNECT_DISABLED || result.action === SPAWN_ACTION_PROFILE_SKIPPED || result.stopping) {
    return 'skipped'
  }
  // inside the latch re-check's run of the restart
  // path's decision, a `failed` launch that left the persona latched gave no
  // information (its definite answers clear the latch first): it is no
  // counted launch failure, and it revokes the run's permit, so the run ends
  // latched and is not cleared after it.
  if (result.action === 'failed' && isInsideLatchRecheck(key)) {
    revokeLatchRecheckRunPermit(key)
    return 'skipped'
  }
  // a launch handed to P's retry timer, or
  // held for P's live-row sequence or an old-life hold or its wait (either
  // `sequenceWaitingCause`), records nothing and is a refusal at a retry,
  // which re-arms the timer.
  if (result.action === SPAWN_ACTION_RETRYING || result.action === 'sequence-waiting') return 'refused'
  // a resumed launch is no success until its row reports in: its
  // record counts it then, or as a failure when the row ends before it does.
  if (result.action === 'resumed') {
    countResumeWhenSettled(key)
    return LAUNCH_RESUMED_UNREPORTED
  }
  return result.action !== 'failed'
}

// ---------------------------------------------------------------------------
// The latch re-check round
// ---------------------------------------------------------------------------

/** The head of the re-check round's own lines. */
const LATCH_RECHECK_SITE = 'latch-recheck'

/** Step 1's `status` read of a latched persona's row. */
export const LATCH_RECHECK_STATUS_READ_SITE: OwnRowReadSite = Object.freeze({ site: LATCH_RECHECK_SITE, what: 'status read' })

/** Step 1's `get` read of a "conflicting labels" latch's row. */
export const LATCH_RECHECK_GET_READ_SITE: OwnRowReadSite = Object.freeze({ site: LATCH_RECHECK_SITE, what: 'get read' })

/** The one `get` before a "not this launch's session" latch's finished-row retry (HO rev 28). */
export const LATCH_RECHECK_FINISHED_ROW_GET_SITE: OwnRowReadSite = Object.freeze({
  site: LATCH_RECHECK_SITE,
  what: "finished-row retry's get",
})

/** What the re-check's plain spawn's lines call it. */
const LATCH_RECHECK_PLAIN_SPAWN_WHAT = "latch re-check's plain spawn"

/** The head of the re-check's `resume` lines. */
const LATCH_RECHECK_RESUME_HEAD = `[slack] ${LATCH_RECHECK_SITE}:`

/**
 * The round's own latch re-check scope (`runInLatchRecheck`), read back by
 * the launch handlers and the latch entries through
 * `latchRecheckRoundScopeOf`:
 *   - `lastRead`: the row state the re-check last read (step 1's, or the
 *     finished-row retry's `get`), which a relatch records in place of a
 * latch-time `status` read (`recordedRowState`);
 *   - `clear`: hands the latch's clear to the clear hand-off, once per round,
 *     for a retry's or run's answer that clears it (`clearLatchBeforeOutcome`).
 */
interface LatchRecheckRoundScope extends LatchRecheckScope {
  lastRead: LatchRowState
  readonly clear: () => void
}

/** The round's scope for persona `key` the current call runs in, if any. Never throws. */
function latchRecheckRoundScopeOf(key: string): LatchRecheckRoundScope | undefined {
  const scope = latchRecheckScopeOf(key)
  return scope !== undefined && 'clear' in scope && 'lastRead' in scope ? (scope as LatchRecheckRoundScope) : undefined
}


function clearLatchBeforeOutcome(key: string): void {
  if (!isInsideLatchRecheck(key)) return
  latchRecheckRoundScopeOf(key)?.clear()
}

/**
 * Whether a launch's thrown `err` is a definite answer to a latch re-check's
 * retry: one that is no CONFLICT, no UNUSABLE NAME, no
 * CONFIG, no collision (`ErrInstanceIdCollision`) and gives information
 * (not UNAVAILABLE, ENVIRONMENT or UNCLASSIFIED, `ErrInvalidFlags` included,
 *). For a spawn, plain or reuse, that is a LAUNCH FAILURE or a
 * DIRECTORY answer (every other name is UNCLASSIFIED to it); for a `resume`
 * also its STATE rows (no transcript, `ErrSpawnNotResumable`,
 * `ErrSpawnNotFound`) and GONE. Decided by class
 * (`src/ad-error-class.ts`). Pure; never throws.
 */
function isDefiniteLaunchAnswer(err: unknown, verb: 'spawn' | 'resume'): boolean {
  if (isAdErrorInstance(err, ErrInstanceIdCollision) || isInvalidFlagsError(err)) return false
  const { errorClass } = classifyAdError(err)
  if (errorClass === AD_ERROR_CLASS_LAUNCH_FAILURE || errorClass === AD_ERROR_CLASS_DIRECTORY) return true
  return verb === 'resume' && (errorClass === AD_ERROR_CLASS_STATE || errorClass === AD_ERROR_CLASS_GONE)
}

/**
 * The latch check after an awaited launch call, asked
 * before a CONFLICT or an UNUSABLE NAME answer sets anything:
 * when persona `key` was latched elsewhere while the call was awaited (a
 * health tick's read, a start pass launch), that latch stands, so nothing is
 * set, nothing more is posted and nothing more is called: one line, and
 * true. A call made inside a latch re-check skips the check: the persona is
 * latched by design there, and the call's CONFLICT is the round's answer
 * (same case: no post; a new case: a relatch). False for any other answer.
 * Never throws.
 *
 * [slack] <site>: <what> refused for <ref>: <failure> — the persona was latched elsewhere during the call, so that latch stands: nothing is set and nothing more is called for it
 */
function latchedElsewhereDuringCall(key: string, err: unknown, site: string, what: string, ref: string): boolean {
  const { errorClass } = classifyAdError(err)
  if (errorClass !== AD_ERROR_CLASS_CONFLICT && errorClass !== AD_ERROR_CLASS_UNUSABLE_NAME) return false
  if (latchRecheckScopeOf(key) !== undefined || !personaLatchedNow(key)) return false
  console.error(latchedElsewhereDuringCallLine(site, what, ref, describeAdFailureForLog(err)))
  return true
}

/**
 * `latchedElsewhereDuringCall`'s line, `failure` the refused call's
 * description (`describeAdFailureForLog`: agent-director's reported name for
 * an UNUSABLE NAME answer):
 *
 * [slack] <site>: <what> refused for <ref>: <failure> — the persona was latched elsewhere during the call, so that latch stands: nothing is set and nothing more is called for it
 *
 * Pure.
 */
export function latchedElsewhereDuringCallLine(site: string, what: string, ref: string, failure: string): string {
  return `[slack] ${site}: ${what} refused for ${ref}: ${failure} — the persona was latched elsewhere during the call, so that latch stands: nothing is set and nothing more is called for it`
}

/**
 * The re-check round's line for a latch whose refused operation and case
 * match no row of the re-check's table: it gets its step-1 read only
 *
 *
 * [slack] latch-recheck: <ref>'s latch (refused=<refused operation>, case=<case>) matches no re-check row — its read only
 *
 * Pure.
 */
export function latchRecheckUnmatchedLine(ref: string, refusedOperation: string, latchCase: string): string {
  return `[slack] ${LATCH_RECHECK_SITE}: ${ref}'s latch (refused=${refusedOperation}, case=${latchCase}) matches no re-check row — its read only`
}

/**
 * The collision row of a latch re-check's own launch (
 * design A3), at the re-check's plain-spawn sites,
 * its reuse and the plain spawn after its `resume`'s `ErrSpawnNotFound`: an
 * `ErrInstanceIdCollision` gives no information while persona `key` is still
 * latched, so it stays latched with no post, no get-then-act and no further
 * call (`latched`). Once the latch has cleared (a `resume` whose definite
 * answer cleared it went on to a spawn that collided), the persona is
 * handled as after a second collision: its retry timer is armed with the
 * collision cause and the answer is `retrying`. One line either way.
 * Never throws.
 */
function latchRecheckCollided(key: string, ref: string, what: string): SpawnPersonaResult {
  if (isInsideLatchRecheck(key)) {
    console.error(latchRecheckCollisionNoInformationLine(ref, what))
    return { key, action: 'latched' }
  }
  const armed = reportReuseCollisionAtSite(key)
  console.error(latchRecheckCollidedAfterClearLine(ref, what, armed))
  return { key, action: SPAWN_ACTION_RETRYING }
}

/**
 * The latch re-check's line when a retry's launch answered
 * `ErrInstanceIdCollision` while the persona is still latched. Pure.
 *
 * [slack] latch-recheck: the <what> of <ref> answered ErrInstanceIdCollision — no information: no get-then-act and nothing more is called; the persona stays latched
 */
export function latchRecheckCollisionNoInformationLine(ref: string, what: string): string {
  return `[slack] ${LATCH_RECHECK_SITE}: the ${what} of ${ref} answered ErrInstanceIdCollision — no information: no get-then-act and nothing more is called; the persona stays latched`
}

/**
 * The latch re-check's line when a launch collided after the latch cleared
 * `armed` whether the retry timer was
 * armed. Pure.
 *
 * [slack] latch-recheck: the <what> of <ref> collided with a live row after the latch cleared — nothing launched; answering retrying, the retry timer <is armed|could not be armed> (cause=collision)
 */
export function latchRecheckCollidedAfterClearLine(ref: string, what: string, armed: boolean): string {
  return `[slack] ${LATCH_RECHECK_SITE}: the ${what} of ${ref} collided with a live row after the latch cleared — nothing launched; answering retrying, the retry timer ${armed ? 'is armed' : 'could not be armed'} (cause=${UNAVAILABLE_RETRY_CAUSE_COLLISION})`
}

/**
 * The latch re-check's line when a "this row's own id" single retry was
 * refused again with that case, so its probe is dropped. Pure.
 *
 * [slack] latch-recheck: <ref>'s "this row's own id" single retry was refused again with that case — its probe is dropped for the rest of this episode
 */
export function latchRecheckProbeDroppedLine(ref: string): string {
  return `[slack] ${LATCH_RECHECK_SITE}: ${ref}'s "this row's own id" single retry was refused again with that case — its probe is dropped for the rest of this episode`
}

/** `[slack] latch-recheck: <ref> is not up — no <call> in this re-check; the persona stays latched`. Pure. */
export function latchRecheckNotUpLine(ref: string, call: string): string {
  return `[slack] ${LATCH_RECHECK_SITE}: ${ref} is not up — no ${call} in this re-check; the persona stays latched`
}

/** The re-check's answer for a persona at the restart cap: no launch and no run of the restart path's decision (`latchRecheckAtCapLine`). */
export const LATCH_RECHECK_AT_CAP = 'at-cap'

/** `[slack] latch-recheck: <ref> is at the restart cap — no <call> in this re-check; the persona stays latched`. Pure. */
export function latchRecheckAtCapLine(ref: string, call: string): string {
  return `[slack] ${LATCH_RECHECK_SITE}: ${ref} is at the restart cap — no ${call} in this re-check; the persona stays latched`
}

/** `[slack] latch-recheck: a launch is in flight for <ref> — no <call> in this re-check`. Pure. */
export function latchRecheckLaunchInFlightLine(ref: string, call: string): string {
  return `[slack] ${LATCH_RECHECK_SITE}: a launch is in flight for ${ref} — no ${call} in this re-check`
}

/** `[slack] latch-recheck: <ref>'s claude_config_dir does not resolve — no <call> in this re-check; the persona stays latched`. Pure. */
export function latchRecheckConfigDirLine(ref: string, call: string, settingKey: string): string {
  return `[slack] ${LATCH_RECHECK_SITE}: ${ref}'s ${settingKey} does not resolve — no ${call} in this re-check; the persona stays latched`
}

/** The restart path's decision's outcomes that complete with no refusal: the run's clear (hatch A3). */
const RESTART_DECISION_CLEARING_OUTCOMES: ReadonlySet<RestartRetryOutcome> = new Set<RestartRetryOutcome>([
  RESTART_OUTCOME_ALREADY_CONNECTED,
  RESTART_OUTCOME_RECONNECTED,
  RESTART_OUTCOME_LAUNCHED,
  RESTART_OUTCOME_COUNTED_FAILURE,
  RESTART_OUTCOME_CAPPED,
])

/** What the re-check round needs, built by `buildLatchRecheck`. */
export interface LatchRecheckRoundDeps {
  /**
   * The server's latch: its own query and record; for the run's permit and
   * the single retry after a cleared probe, its set observers; and, for a
   * "this row's own id" single retry refused again, its probe-dropped mark.
   */
  readonly latch: Pick<ConflictLatch, 'isLatched' | 'record' | 'addSetObserver'> & Partial<Pick<ConflictLatch, 'setProbeDropped'>>
  /** The applied configuration now, read at each round. */
  readonly appliedConfig: () => PersonaConfig | null | undefined
  /** The one clear hand-off: every cleared outcome. */
  readonly clearHandOff: LatchRecheckClearHandOff
  /**
   * The server's relaunch gate (production: `createPersonaRelaunchGate`,
   * the restart path's `canRestart`), asked before each of the
   * round's launches: a persona not up gets no launch. Absent, no persona is
   * refused by it; a gate that throws counts as not up.
   */
  readonly canRelaunch?: (key: string) => boolean
  /**
   * The restart cap query (production: `isAtCap(key, RESTART_FAILURE_CAP)`,
   * `src/backoff.ts`), asked first before each of the round's
   * launches, before a cleared probe's bypassing `find-missing`, and before
   * its run of the restart path's decision: a persona at the cap gets none of
   * them, its reads only (the cap wins over the re-check). Absent, no persona
   * is at the cap; a query that throws counts as at the cap.
   */
  readonly isAtCap?: (key: string) => boolean
  /**
   * The run of the restart path's decision from inside the round's
   * serializer turn, with the re-check's permit (default
   * `runRestartWorkInTurn`, `src/restart.ts`).
   */
  readonly runRestartDecision?: (key: string, cwd: string, permit: LatchRecheckPermit) => Promise<RestartRetryOutcome>
  /** Where the round's lines go. */
  readonly log: (line: string) => void
}

/** `latch.record(key)`, a throw read as no record. Never throws. */
function latchRecordOf(latch: Pick<ConflictLatch, 'record'>, key: string): ConflictLatchRecord | undefined {
  try {
    return latch.record(key)
  } catch {
    return undefined
  }
}

/** The applied persona of `key` and its configuration, or undefined when it is not applied. Never throws. */
function appliedPersonaOf(
  appliedConfig: () => PersonaConfig | null | undefined,
  key: string,
): { readonly persona: Persona; readonly config: PersonaConfig } | undefined {
  try {
    const config = appliedConfig() ?? undefined
    const persona = config?.personas.find((p) => p.key === key)
    return config !== undefined && persona !== undefined && isSupportedPersona(persona) ? { persona, config } : undefined
  } catch {
    return undefined
  }
}

/** A step-1 reading as a latch records it: the state read, no row, or unreadable. */
function latchRowStateOfReading(reading: LatchRecheckReading): LatchRowState {
  switch (reading.kind) {
    case RECHECK_READING_STATE:
      return latchRowStateRead(reading.state)
    case RECHECK_READING_NO_ROW:
      return LATCH_ROW_STATE_NO_ROW
    case RECHECK_READING_FAILED:
      return LATCH_ROW_STATE_UNREADABLE
  }
}

/**
 * A shared own-row `get` read as a re-check reading: a row's state, with
 * whether the latching `provenance_conflict` note is on it; no row; and a
 * failed read, or one that latched with an UNUSABLE NAME answer, as failed.
 */
function recheckReadingOfGet(read: OwnRowRead): LatchRecheckReading {
  switch (read.kind) {
    case OWN_ROW_READ_ROW:
      return Object.freeze({
        kind: RECHECK_READING_STATE,
        state: read.row.state,
        notePresent: isLatchingLivenessNote(read.row.liveness_note),
      })
    case OWN_ROW_READ_ABSENT:
      return RECHECK_READING_NO_ROW_VALUE
    default:
      return RECHECK_READING_FAILED_VALUE
  }
}

/**
 * Step 1's read: one `get` through the shared own-row read
 * for a "conflicting labels" latch (only `get` shows a note), else one
 * `status` through the shared own-row `status` read. Neither skips a latched
 * persona; either may latch it (the note, a `pending` row with no launch
 * start, an UNUSABLE NAME answer), and the round compares the case before
 * and after. A `status` that latched with the same case reads as the state
 * it recorded (unreadable: failed). Never throws.
 */
async function latchRecheckStep1Read(key: string, record: ConflictLatchRecord, ref: string): Promise<LatchRecheckReading> {
  if (record.latchCase === LATCH_CASE_CONFLICTING_LABELS) {
    return recheckReadingOfGet(await readPersonaOwnRow(key, { ...LATCH_RECHECK_GET_READ_SITE, ref }))
  }
  const read = await readPersonaOwnRowStatus(key, { ...LATCH_RECHECK_STATUS_READ_SITE, ref })
  if (read.kind === OWN_ROW_STATUS_SKIPPED) return RECHECK_READING_FAILED_VALUE
  switch (read.kind) {
    case OWN_ROW_STATUS_STATE:
      return Object.freeze({ kind: RECHECK_READING_STATE, state: read.state })
    case OWN_ROW_STATUS_ABSENT:
      return RECHECK_READING_NO_ROW_VALUE
    case OWN_ROW_STATUS_REFUSED:
      return RECHECK_READING_FAILED_VALUE
    case OWN_ROW_STATUS_LATCHED:
      return read.rowState.kind === LATCH_ROW_STATE_KIND_READ
        ? Object.freeze({ kind: RECHECK_READING_STATE, state: read.rowState.state })
        : RECHECK_READING_FAILED_VALUE
  }
}

/** One re-check `read-pane` answer: as the verdicts read it, and the mapper's failure (with its thrown value) when it failed. */
interface LatchRecheckPaneRead {
  readonly answer: LatchRecheckPaneAnswer
  readonly failure?: PaneReadFailure
}

/**
 * One `read-pane` of persona `key`'s own row with `n_lines` 1
 * (`PROBE_PANE_READ_LINES`) through the wrapper, never the shared reader
 * (which skips a latched persona and latches): the probe, or, with
 * `allowPending`, a "conflicting labels" latch's lap `read-pane` of a
 * `pending` row (`allow_pending: true`), which types nothing. A failure is mapped by the pure mapper
 * (`paneReadFailureOf`), a CONFLICT's case recognised from its description.
 * Sets nothing. Never throws.
 */
async function latchRecheckReadPane(key: string, allowPending: boolean): Promise<LatchRecheckPaneRead> {
  try {
    if (!personaEligibleNow(key)) throw new PersonaEligibilityChanged()
    const instance_id = personaInstanceId(key)
    await withOutageDetection(key, undefined, 'read-pane', (client) =>
      client.readPane(
        allowPending
          ? { instance_id, n_lines: PROBE_PANE_READ_LINES, allow_pending: true }
          : { instance_id, n_lines: PROBE_PANE_READ_LINES },
      ),
    )
    return { answer: { kind: PANE_READ_PANE } }
  } catch (err) {
    return latchRecheckPaneFailure(paneReadFailureOf(err))
  }
}

/** A failed re-check `read-pane` as the verdicts read it: its kind and, for a CONFLICT, the case its description gives. */
function latchRecheckPaneFailure(failure: PaneReadFailure): LatchRecheckPaneRead {
  return failure.kind === PANE_READ_CONFLICT
    ? { answer: { kind: failure.kind, conflictCase: recogniseConflictCase(conflictDescriptionOf(failure.error)) }, failure }
    : { answer: { kind: failure.kind }, failure }
}

/** The thrown value a failed `read-pane` carried, for a CONFLICT or an UNUSABLE NAME. */
function paneReadErrorOf(failure: PaneReadFailure | undefined): unknown {
  return failure !== undefined && (failure.kind === PANE_READ_CONFLICT || failure.kind === PANE_READ_UNUSABLE_NAME)
    ? failure.error
    : undefined
}

/**
 * One latch re-check round for persona `key`, run by the
 * re-check timer inside the persona's lifecycle serializer turn, inside the
 * re-check's no-information scope (`runInLatchRecheck`) for every call it
 * makes. One line per round (`latchRecheckRoundLine`): the case, step 1's
 * outcome (so a spawn latch's retry after step 1 found no row, and a "not
 * this launch's session" latch's finished-row retry, each say so; HO rev
 * 15), the call made or none, and the answer's class. In order:
 *
 *   1. Step 1's read (`latchRecheckStep1Read`: `get` for a "conflicting
 *      labels" latch, else `status`, through the shared reads, so their note,
 *      launch-start, UNUSABLE NAME and retired-key rules apply). A read that
 *      latched the persona with another case (a relatch, with its one post)
 *      ends the round, and the next follows the new case; a failed read gives
 *      no information and ends it; a read that latched with the same case
 *      (the note on a "conflicting labels" row) reads as the row it read.
 *   2. The decision (`decideLatchRecheck`), with the key's retired-key
 *      reading (`retiredKeyReadingOf`), then exactly the one call it names,
 *      or none:
 *      - a clear by the read goes to the clear hand-off, with no call;
 *      - the probe and the lap `read-pane` (`latchRecheckReadPane`), judged by
 *        `decideLatchRecheckProbe` and `decideLatchRecheckPendingReadPane`: a
 *        probe that finds the condition cleared is followed, in this round
 *        and with the persona still latched, by one bypassing `find-missing`
 *        and the single retry (`latchRecheckClearedProbeRetry`); the lap
 *        read's pane or GONE clears; a new
 *        CONFLICT case there relatches through the CONFLICT entry, and an
 *        UNUSABLE NAME relatches through the unusable-name entry, each with
 *        the state step 1 read;
 *      - a plain spawn, a reuse or a `resume` (`latchRecheckLaunch`), through
 *        the one handler for each, as the persona's launch in flight and a
 *        launch attempt;
 *      - the finished-row retry: one `get`, then the launch it decides
 *        (`decideFinishedRowLaunch`), or none for a row read live;
 *      - one run of the restart path's decision with the re-check's permit
 *        (`latchRecheckRestartDecision`).
 * Every retry passes the state the re-check last read as its `lastRead`,
 * never nothing, so its CONFLICT relatches with no latch-time read. An
 * answer that leaves the persona latched leads to no further call. A
 * persona not in the applied configuration, or with no latch, gets nothing
 * after its read. A persona at the restart cap (`deps.isAtCap`) still gets
 * its reads (step 1, the probe or lap `read-pane`, the finished-row retry's
 * `get`), so a read can still clear its latch, but no launch, no bypassing
 * `find-missing` and no run of the restart path's decision: one line
 * (`latchRecheckAtCapLine`) where that call would have been made. Never
 * throws.
 */
export async function runLatchRecheckRound(key: string, deps: LatchRecheckRoundDeps): Promise<void> {
  if (!personaEligibleNow(key)) return
  const record = latchRecordOf(deps.latch, key)
  if (record === undefined) return
  const found = appliedPersonaOf(deps.appliedConfig, key)
  const ref = found === undefined ? keyRef(key) : personaRef(found.persona)
  let decidedRecord = record
  let clearedBy: LatchRecheckClearedBy = RECHECK_CLEARED_BY_RETRY
  let handedOff = false
  const log = (line: string): void => {
    try {
      deps.log(line)
    } catch {
      /* a failing log changes nothing the round does */
    }
  }
  const handOff = (cleared: Parameters<LatchRecheckClearHandOff>[1]): void => {
    if (handedOff || !personaEligibleNow(key)) return
    handedOff = true
    try {
      deps.clearHandOff(key, cleared)
    } catch (thrown) {
      log(`[slack] ${LATCH_RECHECK_SITE}: the clear hand-off failed for ${ref}: ${describeThrownValue(thrown)}`)
    }
  }
  const reasonOf = (by: typeof clearedBy): LatchRecoveryReason =>
    by === RECHECK_CLEARED_BY_FINISHED_ROW_RETRY ? LATCH_RECOVERY_REASON_RELAUNCH_NOT_REFUSED : LATCH_RECOVERY_REASON_RETRY_NOT_REFUSED
  const scope: LatchRecheckRoundScope = {
    key,
    isLatched: (k) => deps.latch.isLatched(k),
    lastRead: record.rowState,
    clear: () => handOff({ by: clearedBy, record: decidedRecord, reason: reasonOf(clearedBy) }),
  }
  // Step 1's outcome as the round's line names it (HO rev 15).
  let lineStep: LatchRecheckLineStep = RECHECK_LINE_STEP_NOT_DECIDED
  const line = (latchCase: LatchCase, call: string, said: string): void =>
    log(latchRecheckRoundLine(ref, latchCase, lineStep, call, said))

  await runInLatchRecheck(scope, async () => {
    const reading = await latchRecheckStep1Read(key, record, ref)
    if (!personaEligibleNow(key)) return
    const after = latchRecordOf(deps.latch, key)
    if (after === undefined) {
      line(record.latchCase, RECHECK_CALL_NONE, 'not-latched')
      return
    }
    if (after.latchCase !== record.latchCase) {
      line(record.latchCase, RECHECK_CALL_NONE, `relatched-by-read (case=${after.latchCase})`)
      return
    }
    decidedRecord = after
    if (reading.kind === RECHECK_READING_FAILED) {
      lineStep = RECHECK_STEP_NO_INFORMATION
      line(after.latchCase, RECHECK_CALL_NONE, 'no-information')
      return
    }
    scope.lastRead = latchRowStateOfReading(reading)
    const decision = decideLatchRecheck({ record: after, reading, retiredKeyRecorded: retiredKeyReadingOf(key).recorded })
    lineStep = decision.step
    if (decision.unmatched === true) {
      log(latchRecheckUnmatchedLine(ref, after.refusedOperation, after.latchCase))
    }
    if (decision.clear !== undefined) {
      handOff({
        by: decision.step === RECHECK_STEP_TABLE ? RECHECK_CLEARED_BY_LAUNCH_START_FINISHED : RECHECK_CLEARED_BY_STEP_1,
        record: after,
        reason: decision.clear.reason,
      })
      line(after.latchCase, RECHECK_CALL_NONE, `cleared (${decision.step})`)
      return
    }
    if (decision.call === RECHECK_CALL_NONE) {
      line(after.latchCase, RECHECK_CALL_NONE, 'still-latched')
      return
    }
    if (found === undefined) {
      line(after.latchCase, RECHECK_CALL_NONE, 'not-applied')
      return
    }
    const answerAfter = (action: string): string => {
      const now = latchRecordOf(deps.latch, key)
      if (now === undefined) return `cleared (${action})`
      if (now.latchCase !== after.latchCase) return `relatched (case=${now.latchCase})`
      return action === 'latched' ? 'still-latched' : `no-information (${action})`
    }
    switch (decision.call) {
      case RECHECK_CALL_PROBE:
      case RECHECK_CALL_PENDING_READ_PANE: {
        const pending = decision.call === RECHECK_CALL_PENDING_READ_PANE
        const read = await latchRecheckReadPane(key, pending)
        if (!personaEligibleNow(key)) return
        const verdict = pending
          ? decideLatchRecheckPendingReadPane(after.latchCase, read.answer)
          : decideLatchRecheckProbe(after.latchCase, read.answer)
        let answer: string = verdict
        if (verdict === RECHECK_VERDICT_CLEARED) {
          if (!pending) {
            const retry = await latchRecheckClearedProbeRetry(key, after, reading, found, ref, deps, scope, (by) => {
              clearedBy = by
            })
            line(
              after.latchCase,
              `${decision.call}+${retry.call}`,
              `probe-cleared (${read.answer.kind}); ${'action' in retry ? answerAfter(retry.action) : retry.said}`,
            )
            return
          }
          clearedBy = RECHECK_CLEARED_BY_PENDING_READ_PANE
          handOff({ by: clearedBy, record: after, reason: LATCH_RECOVERY_REASON_RETRY_NOT_REFUSED })
        } else if (verdict === RECHECK_VERDICT_RELATCH) {
          answer = `relatch: ${latchOnConflict(key, paneReadErrorOf(read.failure), REFUSED_OPERATION_NEXT_CHECK_OR_RECOVERY, scope.lastRead)}`
        } else if (verdict === RECHECK_VERDICT_UNUSABLE_NAME) {
          answer = `unusable-name: ${latchOnUnusableName(key, paneReadErrorOf(read.failure), scope.lastRead)}`
        }
        line(after.latchCase, decision.call, `${answer} (${read.answer.kind})`)
        return
      }
      case RECHECK_CALL_PLAIN_SPAWN:
      case RECHECK_CALL_REUSE_SPAWN:
      case RECHECK_CALL_RESUME: {
        clearedBy = RECHECK_CLEARED_BY_RETRY
        const action = await latchRecheckLaunch(decision.call, found, ref, scope.lastRead, deps)
        line(after.latchCase, decision.call, answerAfter(action))
        return
      }
      case RECHECK_CALL_FINISHED_ROW: {
        const got = await readPersonaOwnRow(key, { ...LATCH_RECHECK_FINISHED_ROW_GET_SITE, ref })
        if (got.kind === OWN_ROW_READ_SKIPPED || !personaEligibleNow(key)) return
        const read = recheckReadingOfGet(got)
        const now = latchRecordOf(deps.latch, key)
        if (now === undefined || now.latchCase !== after.latchCase) {
          line(after.latchCase, RECHECK_CALL_FINISHED_ROW, answerAfter('latched'))
          return
        }
        if (read.kind === RECHECK_READING_FAILED) {
          line(after.latchCase, RECHECK_CALL_FINISHED_ROW, 'no-information (get)')
          return
        }
        scope.lastRead = latchRowStateOfReading(read)
        const hasSessionId = got.kind === OWN_ROW_READ_ROW && rowHasSessionId(got.row)
        const launch = decideFinishedRowLaunch(read, hasSessionId, retiredKeyReadingOf(key).recorded)
        if (launch === RECHECK_CALL_NONE) {
          line(after.latchCase, RECHECK_CALL_FINISHED_ROW, `still-latched (row ${describeLatchRowState(scope.lastRead)}; no launch)`)
          return
        }
        clearedBy = RECHECK_CLEARED_BY_FINISHED_ROW_RETRY
        const action = await latchRecheckLaunch(launch, found, ref, scope.lastRead, deps)
        line(after.latchCase, `${RECHECK_CALL_FINISHED_ROW}:${launch}`, answerAfter(action))
        return
      }
      case RECHECK_CALL_RESTART_DECISION: {
        clearedBy = RECHECK_CLEARED_BY_RESTART_DECISION
        const outcome = await latchRecheckRestartDecision(key, found.persona, deps, scope)
        line(after.latchCase, RECHECK_CALL_RESTART_DECISION, answerAfter(outcome))
        return
      }
    }
  })
}

/** What the single retry after a cleared probe made: its call label and the retry's action, or why none was made. */
type ClearedProbeRetry =
  | { readonly call: string; readonly action: string }
  | { readonly call: string; readonly said: string }

/**
 * After a re-check's probe found the condition cleared (design
 * A3), inside the round, its scope and P's serializer turn, with P still
 * latched until the retry's answer clears it:
 *
 *   1. the single retry's call (`decideClearedProbeRetry` on the record,
 *      step 1's reading and the retired-key reading): none, for a plain
 *      spawn whose step-1 row reads live, ends here with no further call;
 *      so does a persona at the restart cap (`deps.isAtCap`), with one line
 *      (`latchRecheckAtCapLine`) and no `find-missing`, which only serves
 *      the retry;
 *   2. one bypassing `find-missing` (`bypassingFindMissingSweep`, no
 *      next-step `get`). A refusal (UNAVAILABLE, ENVIRONMENT, CONFIG,
 *      UNCLASSIFIED) means no retry in this round and no post: P stays
 *      latched, and the next round probes again; inside the scope it arms
 *      nothing, a CONFIG answer raises `ad-config-malformed` and an
 *      ENVIRONMENT answer `tmux-unavailable`. Its post-run `get` skips the
 *      latched P, so it never relatches P; its latched answer
 *      (`FIND_MISSING_LATCHED`, for a P latched before the run), a result
 *      and any other failure all go on to the retry;
 *   3. exactly one retry, through the same handlers and permit as the
 *      round's own: a launch (`latchRecheckLaunch`, cleared as a retry) or
 *      one run of the restart path's decision (`latchRecheckRestartDecision`).
 *      Its answer is judged as any retry's: an `ErrInstanceIdCollision`
 *      gives no information (no post, no get-then-act).
 *
 * A "this row's own id" `resume` or reuse whose single retry is refused
 * again with that case (a same-case set seen during the retry, the latch
 * still on that case after it) has its probe dropped for the rest of the
 * episode (`setProbeDropped`first table row), with one
 * line. `setClearedBy` tells the round what a clear during the retry is.
 * Never throws.
 *
 * [slack] latch-recheck: <ref>'s "this row's own id" single retry was refused again with that case — its probe is dropped for the rest of this episode
 */
async function latchRecheckClearedProbeRetry(
  key: string,
  record: ConflictLatchRecord,
  reading: LatchRecheckReading,
  found: { readonly persona: Persona; readonly config: PersonaConfig },
  ref: string,
  deps: LatchRecheckRoundDeps,
  scope: LatchRecheckRoundScope,
  setClearedBy: (by: LatchRecheckClearedBy) => void,
): Promise<ClearedProbeRetry> {
  const call = decideClearedProbeRetry(record, reading, retiredKeyReadingOf(key).recorded)
  if (call === RECHECK_CALL_NONE) {
    return { call: RECHECK_CALL_NONE, said: `no retry (row ${describeLatchRowState(scope.lastRead)})` }
  }
  if (latchRecheckAtCap(deps, key)) {
    console.error(latchRecheckAtCapLine(ref, call))
    return { call: RECHECK_CALL_NONE, said: `no retry (${LATCH_RECHECK_AT_CAP})` }
  }
  const sweep = await bypassingFindMissingSweep(key, LATCH_RECHECK_SITE)
  if (sweep === FIND_MISSING_REFUSED) return { call: 'find-missing', said: 'find-missing refused; no retry' }
  const now = latchRecordOf(deps.latch, key)
  if (now === undefined) return { call: 'find-missing', said: 'not-latched' }
  if (now.latchCase !== record.latchCase) return { call: 'find-missing', said: `relatched (case=${now.latchCase})` }
  let sameCaseSet = false
  let removeObserver: (() => void) | undefined
  try {
    removeObserver = deps.latch.addSetObserver((event) => {
      if (event.key === key && event.outcome === CONFLICT_LATCH_SET_SAME_CASE) sameCaseSet = true
    })
  } catch {
    removeObserver = undefined
  }
  let action: string
  try {
    if (call === RECHECK_CALL_RESTART_DECISION) {
      setClearedBy(RECHECK_CLEARED_BY_RESTART_DECISION)
      action = await latchRecheckRestartDecision(key, found.persona, deps, scope)
    } else {
      setClearedBy(RECHECK_CLEARED_BY_RETRY)
      action = await latchRecheckLaunch(call, found, ref, scope.lastRead, deps)
    }
  } finally {
    try {
      removeObserver?.()
    } catch {
      /* the observer only marks a same-case answer this retry has had */
    }
  }
  if (record.latchCase === LATCH_CASE_OWN_ID && sameCaseSet && latchRecordOf(deps.latch, key)?.latchCase === LATCH_CASE_OWN_ID) {
    let dropped = false
    try {
      dropped = deps.latch.setProbeDropped?.(key) === true
    } catch {
      dropped = false
    }
    if (dropped) {
      console.error(latchRecheckProbeDroppedLine(ref))
    }
  }
  return { call: `find-missing+${call}`, action }
}

/**
 * A latch re-check's one launch of persona `found.persona`: `call` a plain spawn, a reuse or a `resume`, through the one
 * handler for each, never copied: the plain-spawn outcome handler
 * (`plainSpawnOutcomeAt`), the reuse launch
 * (`reuseSpawnForPersona`) and the `resume` outcome handler
 * (`resumeAtSite`). `lastRead` is the state the re-check last read,
 * which a CONFLICT or UNUSABLE NAME answer records, so a relatch makes no
 * latch-time read. Inside the re-check's scope each answer is handled as
 * says: a launch that was not refused, or a definite failure,
 * clears the latch first through the handlers' clear hook
 * (`clearLatchBeforeOutcome`); an `ErrInstanceIdCollision` gives no
 * information (`latchRecheckCollided`); an UNAVAILABLE answer makes no `get`
 * (`afterLaunchUnavailable`); nothing is armed, started or fed while the
 * persona is latched. A `resume`'s no-transcript answer, which clears, goes
 * on to the no-transcript step's reuse (`noTranscriptReuse`, its
 * lost-transcript diagnosis included); its `ErrSpawnNotResumable`, which
 * clears, arms the lost-race cause and answers `retrying`, as the lost race
 * does. A definite answer is handled by its own class, counting included: once the launch settles its result is counted
 * as any launch outside the restart path's is
 * (`countLaunchOutsideRestartWork`): a success resets the persona's failure
 * count, and a LAUNCH FAILURE or DIRECTORY answer (marked `countedClass`) is
 * one counted launch failure; nothing else is counted.
 *
 * Before any call it asks the restart cap first (`deps.isAtCap`
 * `LATCH_RECHECK_AT_CAP`), so a persona at the cap is not relaunched
 * by the re-check; then the gates every other launch path asks, in
 * `launchSession`'s and `spawnForPersona`'s order, through their own
 * functions, and makes no call when one stops it: the relaunch gate
 * (`deps.canRelaunch`, `not-up`); the `ErrInvalidFlags` held
 * gate (`heldGateReadingOf`, read directly because `heldResult` defers to
 * the latched gate, which the re-check is: `held`); and the
 * old-life hold step (`oldLifeHoldStep` with its latch re-check option:
 * `sequence-waiting`). Each is one line and no answer to the
 * retry: the persona stays latched with no post, and the next round asks
 * again.
 *
 * The launch is registered as the persona's launch in flight (a teardown
 * waits for it through `whenLaunchSettled`) and runs as a launch attempt
 * (`runInAttempt`), as `spawnForPersona`'s ladder does; with a launch already
 * in flight for the persona, a dry run or a `claude_config_dir` that does not
 * resolve, no call is made. Agent-director owns pre-trust. Answers the launch's
 * action, or why none was made. Never throws.
 *
 * [slack] latch-recheck: <ref> is at the restart cap — no <call> in this re-check; the persona stays latched
 * [slack] latch-recheck: <ref> is not up — no <call> in this re-check; the persona stays latched
 */
async function latchRecheckLaunch(
  call: LatchRecheckCall,
  found: { readonly persona: Persona; readonly config: PersonaConfig },
  ref: string,
  lastRead: LatchRowState,
  deps: Pick<LatchRecheckRoundDeps, 'canRelaunch' | 'isAtCap' | 'latch'>,
): Promise<string> {
  const { persona, config } = found
  const { key } = persona
  if (latchRecheckAtCap(deps, key)) {
    console.error(latchRecheckAtCapLine(ref, call))
    return LATCH_RECHECK_AT_CAP
  }
  if (!latchRecheckMayRelaunch(deps, key)) {
    console.error(latchRecheckNotUpLine(ref, call))
    return 'not-up'
  }
  const held = heldGateReadingOf(key)
  if (held !== undefined) return heldAnswer(key, ref, LATCH_RECHECK_SITE, held).action
  if (oldLifeHoldStep(persona, LATCH_RECHECK_SITE, ref, { latchRecheck: true })) return 'sequence-waiting'
  if (inFlightLaunches.has(key)) {
    console.error(latchRecheckLaunchInFlightLine(ref, call))
    return 'launch-in-flight'
  }
  if (isDryRun()) {
    console.error(`[slack] dry-run: skipping the latch re-check's ${call} for ${ref}`)
    return 'dry-run'
  }
  const configDir = checkLaunchConfigDir(persona)
  if (!configDir.ok) {
    console.error(latchRecheckConfigDirLine(ref, call, agentProfileFor(persona.agent).agentFolder.settingKey))
    return 'config-dir-unresolvable'
  }
  endPromptRowDeferral(key)
  const launch = runInAttempt(key, 'launch', () => latchRecheckLaunchCall(call, found, ref, lastRead, deps.latch))
  inFlightLaunches.set(key, launch)
  try {
    const result = await launch
    // a definite answer is handled by its own class, counting
    // included, as any launch outside the restart path's is.
    countLaunchOutsideRestartWork(key, ref, result, `[slack] ${LATCH_RECHECK_SITE}:`)
    return result.action
  } finally {
    if (inFlightLaunches.get(key) === launch) {
      inFlightLaunches.delete(key)
      cancelledLaunchWaits.delete(key)
    }
  }
}

/** The re-check's relaunch gate for persona `key`: true with no gate given; a gate that throws counts as not up. Never throws. */
function latchRecheckMayRelaunch(deps: Pick<LatchRecheckRoundDeps, 'canRelaunch'>, key: string): boolean {
  if (deps.canRelaunch === undefined) return true
  try {
    return deps.canRelaunch(key) === true
  } catch {
    return false
  }
}

/** The re-check's restart cap gate for persona `key`: false with no query given; a query that throws counts as at the cap. Never throws. */
function latchRecheckAtCap(deps: Pick<LatchRecheckRoundDeps, 'isAtCap'>, key: string): boolean {
  if (deps.isAtCap === undefined) return false
  try {
    return deps.isAtCap(key) === true
  } catch {
    return true
  }
}

/**
 * `latchRecheckLaunch`'s one call through its handler. Before its `resume`,
 * a provenance read of the row: a row missing its `tag_prompt` label, or
 * after that a row whose own `agent` is not the persona's, or, for a
 * matching Agent, a row whose `session_id` is non-empty and whose Start
 * Labels differ from `found.persona`'s `model` or `effort`, or whose Bot MCP
 * URL label is missing or differs for an Agent that compares it
 * (`latchRecheckResumeDecisionOf`), is not resumed. A finished row
 * (`AGENT_DIRECTOR_DEAD_STATES`) gets the re-check's reuse spawn of the same
 * id, after its reason's one Fresh-Start Line (none for the `tag_prompt`
 * marker); a finished row whose Agent cannot be read gets no call, one
 * line (`agentUnreadableDeferLine`) and `retrying`; a live row gets no call
 * and answers `retrying`, with no line. An absent row, or a matching row
 * whose values match, takes the `resume`. Never throws.
 */
/**
 * The latch re-check's Resume Decision on its one provenance read of a row
 * whose `tag_prompt` marker is present: `resume`; `reuse` with its reason's
 * one Fresh-Start Line (an Agent Switch, differing Start Values on a row
 * holding a conversation, or a Bot MCP URL label missing or different for
 * an Agent that compares it); or `defer` with the unreadable-Agent line. The
 * lines are built, not logged: only a finished row logs one.
 */
type LatchRecheckResumeDecision =
  | { readonly kind: 'resume'; readonly rowAgent: RowAgentKind }
  | { readonly kind: 'reuse'; readonly line?: (ref: string) => string; readonly rowAgent: RowAgentKind }
  | { readonly kind: 'defer'; readonly line: (ref: string) => string }

/**
 * `LatchRecheckResumeDecision` for `row` against `persona` and the running
 * server settings in `config`, through the one row comparison
 * (`compareRowToPersona`): a row missing its `tag_prompt` marker
 * (`tagPromptMissing`) is reused first, with no Fresh-Start Line; then the
 * Agent step; then, for a matching Agent only, the Start Values (a row with
 * a session id) and the Bot MCP URL. Each answer carries the row's Agent
 * reading for the reuse's success line. No read. Pure but for the
 * comparison's file-system resolution.
 */
function latchRecheckResumeDecisionOf(row: GetResult, persona: Persona, config: PersonaConfig, tagPromptMissing: boolean): LatchRecheckResumeDecision {
  const comparison = compareRowToPersona(row, persona, spawnHomeDir(), undefined, _configDirFs, config)
  const { agentComparison } = comparison
  // the `tag_prompt` branch keeps precedence over every later step.
  if (tagPromptMissing) return { kind: 'reuse', rowAgent: agentComparison.kind }
  switch (agentComparison.kind) {
    case ROW_AGENT_DIFFERENT:
      return {
        kind: 'reuse',
        line: (ref) => agentSwitchFreshStartLine(ref, agentComparison.rowAgent, agentComparison.configuredAgent),
        rowAgent: agentComparison.kind,
      }
    case ROW_AGENT_UNREADABLE:
      return { kind: 'defer', line: agentUnreadableDeferLine }
    case ROW_AGENT_MATCH:
      break
  }
  const differing = rowHasSessionId(row) ? comparison.startValuesDiffering ?? [] : []
  if (differing.length > 0) return { kind: 'reuse', line: (ref) => freshStartLine(ref, differing), rowAgent: agentComparison.kind }
  if (mcpUrlDiffers(comparison)) return { kind: 'reuse', line: mcpUrlFreshStartLine, rowAgent: agentComparison.kind }
  return { kind: 'resume', rowAgent: agentComparison.kind }
}

async function latchRecheckLaunchCall(
  call: LatchRecheckCall,
  found: { readonly persona: Persona; readonly config: PersonaConfig },
  ref: string,
  lastRead: LatchRowState,
  latch: Pick<ConflictLatch, 'addSetObserver'>,
): Promise<SpawnPersonaResult> {
  const { persona, config } = found
  const { key } = persona
  if (call === RECHECK_CALL_REUSE_SPAWN) {
    const reused = await reuseSpawnForPersona(persona, config, { isStartup: false, lastRead })
    return isReuseSpawnCollided(reused) ? latchRecheckCollided(key, ref, REUSE_SPAWN_WHAT) : reused
  }
  if (call === RECHECK_CALL_PLAIN_SPAWN) {
    return plainSpawnOutcomeAt<SpawnPersonaResult>({
      persona,
      isStartup: false,
      ref,
      config,
      what: LATCH_RECHECK_PLAIN_SPAWN_WHAT,
      lastRead,
      marksDirectoryCounted: true,
      spawnedLine: () => `[slack] ${LATCH_RECHECK_SITE}: ${LATCH_RECHECK_PLAIN_SPAWN_WHAT} of ${ref} was not refused — spawned`,
      collided: () => Promise.resolve(latchRecheckCollided(key, ref, LATCH_RECHECK_PLAIN_SPAWN_WHAT)),
    })
  }
  // a latch retry also cannot restore an old conversation.
  // this retry starts latched, so observe new sets while
  // its provenance read is in flight, including a same-case set that keeps
  // the existing record. Neither that refusal nor this read's own latch may
  // be cleared by a subsequent launch's success.
  let relatched = false
  let removeObserver: () => void
  try {
    removeObserver = latch.addSetObserver(event => { if (event.key === key) relatched = true })
  } catch (err) {
    console.error(`[slack] ${LATCH_RECHECK_SITE}: could not observe latch changes before the resume of ${ref}: ${describeThrownValue(err)} — no launch is made; the persona stays latched`)
    return { key, action: SPAWN_ACTION_RETRYING }
  }
  let provenance: OwnRowRead
  try {
    provenance = await readPersonaOwnRow(key, { site: LATCH_RECHECK_SITE, what: 'before resume', ref })
  } finally {
    try { removeObserver() } catch { /* the observer only records sets during this read */ }
  }
  if (provenance.kind === OWN_ROW_READ_SKIPPED) return { key, action: 'deferred' }
  if (relatched || (provenance.kind === OWN_ROW_READ_ROW && provenance.latched)) return { key, action: 'latched' }
  // The provenance read's Agent reading, for a reuse after the resume's no-transcript answer; none with no row.
  let resumeRowAgent: RowAgentKind | undefined
  if (provenance.kind === OWN_ROW_READ_ROW) {
    const { row } = provenance
    const tagPromptMissing = noteTagPromptReading(key, row)
    // the `tag_prompt` branch keeps precedence; then the Agent step, then,
    // for a matching Agent, a conversation started with another `model` or
    // `effort`, or a Bot MCP URL label missing or different for an Agent
    // that compares it, is not resumed. All from this one provenance read.
    const decision = latchRecheckResumeDecisionOf(row, persona, config, tagPromptMissing)
    if (decision.kind === 'resume') {
      // The shared resume handler below keeps its existing outcome table.
      resumeRowAgent = decision.rowAgent
    } else if (AGENT_DIRECTOR_DEAD_STATES.has(row.state)) {
      // a finished row: its reason's one line, then the shared reuse; a row
      // whose Agent cannot be read keeps the no-call retry, with its line.
      const line = decision.line?.(ref)
      if (line !== undefined) console.error(line)
      if (decision.kind === 'defer') return { key, action: SPAWN_ACTION_RETRYING }
      const reused = await reuseSpawnForPersona(persona, config, { isStartup: false, lastRead: latchRowStateRead(row.state), rowAgent: decision.rowAgent })
      return isReuseSpawnCollided(reused) ? latchRecheckCollided(key, ref, REUSE_SPAWN_WHAT) : reused
    } else {
      // a live or unknown-state row gets no call and no line; a later
      // legitimate Launch applies the difference.
      return { key, action: SPAWN_ACTION_RETRYING }
    }
  } else if (provenance.kind !== OWN_ROW_READ_ABSENT) {
    return { key, action: SPAWN_ACTION_RETRYING }
  }
  return resumeAtSite<SpawnPersonaResult>({
    persona,
    isStartup: false,
    ref,
    lastRead,
    runningAgent: provenance.kind === OWN_ROW_READ_ROW ? supportedRowAgentOf(provenance.row.agent) : undefined,
    config,
    head: LATCH_RECHECK_RESUME_HEAD,
    marksDirectoryCounted: true,
    noTranscript: async (err) => {
      console.error(
        `${LATCH_RECHECK_RESUME_HEAD} ${describeAgentDirectorFailure(err)} on the re-check's resume of ${ref} — a reuse spawn of the same id follows; nothing is deleted`,
      )
      const reused = await noTranscriptReuse(persona, config, err, { isStartup: false, lastRead, retiredAtStart: undefined, rowAgent: resumeRowAgent })
      return isReuseSpawnCollided(reused) ? latchRecheckCollided(key, ref, REUSE_SPAWN_WHAT) : reused
    },
    notResumable: () => {
      const armed = reportLostRaceAtSite(key)
      console.error(
        `${LATCH_RECHECK_RESUME_HEAD} ErrSpawnNotResumable on the re-check's resume of ${ref} — its row turned live since the re-check read it; nothing is killed or launched, answering retrying; the retry timer ${armed ? 'is armed' : 'could not be armed'} (cause=${UNAVAILABLE_RETRY_CAUSE_LOST_RACE})`,
      )
      return Promise.resolve({ key, action: SPAWN_ACTION_RETRYING })
    },
    plainSpawnCollided: () => Promise.resolve(latchRecheckCollided(key, ref, RESUME_NOT_FOUND_SPAWN_WHAT)),
  })
}

/** The re-check's answer when the latch's set observer could not be added for its run of the restart path's decision: no run. */
export const LATCH_RECHECK_OBSERVER_FAILED = 'observer-failed'

/**
 * The re-check's line when the latch's set observer could not be added for
 * its run of the restart path's decision, `failure` what adding it threw
 *
 *
 * [slack] latch-recheck: the latch's set observer could not be added for <ref>'s run of the restart path's decision: <failure> — its permit could not be revoked, so no run is made; the persona stays latched
 *
 * Pure.
 */
export function latchRecheckObserverFailedLine(ref: string, failure: string): string {
  return `[slack] ${LATCH_RECHECK_SITE}: the latch's set observer could not be added for ${ref}'s run of the restart path's decision: ${failure} — its permit could not be revoked, so no run is made; the persona stays latched`
}

/**
 * A latch re-check's one run of the restart path's decision for persona
 * `persona`, inside the round's serializer
 * turn (`runRestartWorkInTurn`, never the retry entry, which would wait on
 * that turn). It carries the re-check's permit, so the restart work's latched
 * gates, the launch it reaches (`spawnForPersona`'s gate, `launchSession`) and
 * every stop built on `personaLatchedNow` let it through. The permit is
 * revoked at the run's first refusal: any set of the persona's latch while
 * the run goes (a CONFLICT, whatever its case, an UNUSABLE NAME, a note or
 * a `pending` row with no launch start its reads meet), seen through a set
 * observer on the latch that lives for the run only; and by the run's launch
 * when its answer gives no information while the persona is still latched
 * (UNAVAILABLE, ENVIRONMENT, UNCLASSIFIED, or CONFIG, which keeps the latch:
 * `launchSession`), which is then no counted launch failure. From
 * then on every gate stops it, so a run that leaves the persona latched makes
 * no further call, and it is not cleared after it.
 * A run whose answer clears the latch does so before any step that stops for
 * a latched persona: a launch's through the handlers' clear hook, a
 * sequence's through the start entry's; and a run that completes with no
 * refusal (connected, reconnected, launched, or a counted failure) clears it
 * after the run when nothing has. The restart cap is asked first
 * (`deps.isAtCap`; the restart work itself does not ask it): at the cap no
 * run is made, with one line (`latchRecheckAtCapLine`), no information, and
 * the answer `LATCH_RECHECK_AT_CAP`. When the set observer cannot be added,
 * the permit could not be revoked, so no run is made: one line
 * (`latchRecheckObserverFailedLine`), no information, and the answer
 * `LATCH_RECHECK_OBSERVER_FAILED`. Answers the run's outcome. Never throws.
 */
async function latchRecheckRestartDecision(
  key: string,
  persona: Persona,
  deps: LatchRecheckRoundDeps,
  scope: LatchRecheckRoundScope,
): Promise<string> {
  if (latchRecheckAtCap(deps, key)) {
    console.error(latchRecheckAtCapLine(personaRef(persona), RECHECK_CALL_RESTART_DECISION))
    return LATCH_RECHECK_AT_CAP
  }
  let refused = false
  let noInformation = false
  let ended = false
  const permit: LatchRecheckRunPermit = {
    holds: () => !refused && !noInformation && !ended,
    revoke: () => {
      noInformation = true
    },
  }
  // The observer revokes the permit at the run's first refusal: with none,
  // the permit could not be revoked, so no run is made.
  let removeObserver: () => void
  try {
    removeObserver = deps.latch.addSetObserver((event) => {
      if (event.key === key) refused = true
    })
  } catch (thrown) {
    console.error(latchRecheckObserverFailedLine(personaRef(persona), describeThrownValue(thrown)))
    return LATCH_RECHECK_OBSERVER_FAILED
  }
  let outcome: RestartRetryOutcome
  try {
    outcome = await (deps.runRestartDecision ?? runRestartWorkInTurn)(key, persona.working_directory, permit)
  } catch (thrown) {
    console.error(`[slack] ${LATCH_RECHECK_SITE}: the run of the restart path's decision failed for ${personaRef(persona)}: ${describeThrownValue(thrown)}`)
    return 'failed'
  } finally {
    ended = true
    try {
      removeObserver()
    } catch {
      /* the observer only revokes a permit that no longer holds */
    }
  }
  let stillLatched: boolean
  try {
    stillLatched = deps.latch.isLatched(key) === true
  } catch {
    stillLatched = true
  }
  if (stillLatched && !refused && !noInformation && RESTART_DECISION_CLEARING_OUTCOMES.has(outcome)) scope.clear()
  return outcome
}

/**
 * The latch re-check's permit for its one run of the restart path's decision
 * (`latchRecheckRestartDecision`), which the run's own launch revokes
 * (`revoke`) when its answer gives no information while the persona is still
 * latched (`launchSession`): from then on every
 * latched gate stops the run, and the run is not cleared after it.
 */
interface LatchRecheckRunPermit extends LatchRecheckPermit {
  readonly revoke: () => void
}

/**
 * Revoke the permit of the latch re-check's run of the restart path's
 * decision the current call runs in for persona `key`
 * (`LatchRecheckRunPermit`), if any; a scope with no permit, or a permit the
 * re-check did not make, is left as it is. Never throws.
 */
function revokeLatchRecheckRunPermit(key: string): void {
  const permit = latchRecheckScopeOf(key)?.permit
  if (permit === undefined || !('revoke' in permit) || typeof permit.revoke !== 'function') return
  try {
    permit.revoke()
  } catch {
    /* a permit that cannot be revoked leaves the run's own gates to stop it */
  }
}

// ---------------------------------------------------------------------------
// After a latch clears
// ---------------------------------------------------------------------------

/** The head of the after-clear sequence's lines. */
const LATCH_CLEAR_SITE = 'latch-clear'

// The after-clear sequence's lines (`runLatchClearSequence`), one builder
// each; `ref` is the persona's reference, `failure` a thrown value's
// description (`describeThrownValue`). Pure.

/** `[slack] latch-clear: <ref> is not in the applied configuration — no find-missing and no retry after its latch cleared` */
export function latchClearNotAppliedLine(ref: string): string {
  return `[slack] ${LATCH_CLEAR_SITE}: ${ref} is not in the applied configuration — no find-missing and no retry after its latch cleared`
}

/** `[slack] latch-clear: <ref> is latched again before the run that follows its clear — nothing is called for it` */
export function latchClearRelatchedBeforeRunLine(ref: string): string {
  return `[slack] ${LATCH_CLEAR_SITE}: ${ref} is latched again before the run that follows its clear — nothing is called for it`
}

/** `[slack] latch-clear: the bypassing find-missing after <ref>'s latch cleared was refused — no launch in this attempt; the persona is left to its retry timer` */
export function latchClearFindMissingRefusedLine(ref: string): string {
  return `[slack] ${LATCH_CLEAR_SITE}: the bypassing find-missing after ${ref}'s latch cleared was refused — no launch in this attempt; the persona is left to its retry timer`
}

/** `[slack] latch-clear: <ref> is latched again after the bypassing find-missing that followed its clear — no retry` */
export function latchClearRelatchedAfterFindMissingLine(ref: string): string {
  return `[slack] ${LATCH_CLEAR_SITE}: ${ref} is latched again after the bypassing find-missing that followed its clear — no retry`
}

/** The head both "retry at once" lines start with: `[slack] latch-clear: <ref>'s retry at once after its latch cleared ` */
export function latchClearRetryAtOnceLineHead(ref: string): string {
  return `[slack] ${LATCH_CLEAR_SITE}: ${ref}'s retry at once after its latch cleared `
}

/** `[slack] latch-clear: <ref>'s retry at once after its latch cleared answered <outcome>` */
export function latchClearRetryAnsweredLine(ref: string, outcome: string): string {
  return `${latchClearRetryAtOnceLineHead(ref)}answered ${outcome}`
}

/** `[slack] latch-clear: <ref>'s retry at once after its latch cleared failed: <failure>` */
export function latchClearRetryFailedLine(ref: string, failure: string): string {
  return `${latchClearRetryAtOnceLineHead(ref)}failed: ${failure}`
}

/** `[slack] latch-clear: the run after <ref>'s latch cleared could not be run in its serializer turn: <failure>` */
export function latchClearNotRunInTurnLine(ref: string, failure: string): string {
  return `[slack] ${LATCH_CLEAR_SITE}: the run after ${ref}'s latch cleared could not be run in its serializer turn: ${failure}`
}

/** `[slack] latch-clear: the clear of <ref> failed: <failure> — nothing runs after it` */
export function latchClearClearFailedLine(ref: string, failure: string): string {
  return `[slack] ${LATCH_CLEAR_SITE}: the clear of ${ref} failed: ${failure} — nothing runs after it`
}

/** `[slack] latch-clear: the run after <ref>'s latch cleared failed: <failure>` */
export function latchClearRunFailedLine(ref: string, failure: string): string {
  return `[slack] ${LATCH_CLEAR_SITE}: the run after ${ref}'s latch cleared failed: ${failure}`
}

/** `[slack] latch-clear: the reset of <ref>'s restart failure count after its clear by hand failed: <failure>` */
export function latchClearRestartResetFailedLine(ref: string, failure: string): string {
  return `[slack] ${LATCH_CLEAR_SITE}: the reset of ${ref}'s restart failure count after its clear by hand failed: ${failure}`
}

/** The persona was not latched: the clear entry did nothing, and nothing followed. */
export const LATCH_CLEAR_SEQUENCE_NOT_LATCHED = 'not-latched'
/** The persona is not in the applied configuration when the run's turn came: cleared, with no `find-missing` and no retry. */
export const LATCH_CLEAR_SEQUENCE_NOT_APPLIED = 'not-applied'
/** The bypassing `find-missing` was refused: no launch in that attempt; the persona is left to its retry timer. */
export const LATCH_CLEAR_SEQUENCE_FIND_MISSING_REFUSED = 'find-missing-refused'
/**
 * The persona was latched again when the run's turn came (no call), or by
 * the time the bypassing `find-missing` was done (a note still present): no
 * retry.
 */
export const LATCH_CLEAR_SEQUENCE_RELATCHED = 'relatched'
/** The persona was retried at once; `outcome` is the in-turn retry entry's answer. */
export const LATCH_CLEAR_SEQUENCE_RETRIED = 'retried'
/** The retry rejected (an unguarded dependency threw), or the run could not be submitted or rejected in the serializer. */
export const LATCH_CLEAR_SEQUENCE_RETRY_FAILED = 'retry-failed'

/** What one after-clear sequence did. */
export type LatchClearSequenceOutcome =
  | {
      readonly kind:
        | typeof LATCH_CLEAR_SEQUENCE_NOT_LATCHED
        | typeof LATCH_CLEAR_SEQUENCE_NOT_APPLIED
        | typeof LATCH_CLEAR_SEQUENCE_FIND_MISSING_REFUSED
        | typeof LATCH_CLEAR_SEQUENCE_RELATCHED
        | typeof LATCH_CLEAR_SEQUENCE_RETRY_FAILED
    }
  | { readonly kind: typeof LATCH_CLEAR_SEQUENCE_RETRIED; readonly outcome: RestartRetryOutcome }

/** What the after-clear sequence needs. */
export interface LatchClearSequenceDeps {
  /** The one clear entry (`createLatchClear`, `src/conflict-latch.ts`). */
  readonly clear: LatchClear
  /** The applied configuration now. */
  readonly appliedConfig: () => PersonaConfig | null | undefined
  /**
   * The one persona lifecycle serializer's submit (`PersonaSerializer.run`):
   * a clear by hand (`runLatchClearSequence`) submits one job through it,
   * the clear its first step and the after-clear run in the same turn, never
   * awaiting it from inside a turn.
   */
  readonly serialize: <T>(key: string, operation: () => T | Promise<T>) => Promise<T>
  /**
   * The persona's retry at once, called inside the run's serializer turn, so
   * it must not submit through the serializer: one run of the restart path's
   * decision through the in-turn retry entry (default:
   * `runRestartRetryInTurn`, `src/restart.ts`, with the server's "blocks a
   * retry" query, `personaRetryBlockCause`).
   */
  readonly retryAtOnce?: (key: string, cwd: string) => Promise<RestartRetryOutcome>
  /**
   * The reset of the persona's restart failure count and its cap-notified
   * latch (production: `forgetFailures`, `src/backoff.ts`,
   *), made by a clear by hand (`runLatchClearSequence`) only:
   * once its clear has cleared a latch, before `cleared` settles and before
   * the retry at once, so the restart cap does not refuse that retry. A clear
   * that finds the persona unlatched resets nothing, and the re-check's own
   * clears never call it. Absent, a clear by hand resets nothing. A throw is
   * logged (`latchClearRestartResetFailedLine`) and changes nothing else the
   * sequence does.
   */
  readonly resetRestartFailures?: (key: string) => void
  /** Where the sequence's lines go. A throwing log is swallowed. */
  readonly log: (line: string) => void
}

/** How the after-clear sequence runs. */
export interface LatchClearSequenceOptions {
  /**
   * Whether one bypassing `find-missing` runs before the retry: true (the
   * default) after a clear by the re-check's step 1 or by hand; false after a
   * "launch start not recorded" latch's clear on `ended` or `missing` and a
   * "conflicting labels" latch's clear by its `read-pane` of a `pending` row
   * (design A3).
   */
  readonly findMissingFirst?: boolean
}

/**
 * The default retry at once: the in-turn retry entry with the server's
 * "blocks a retry" query, its gates and accounting those of
 * the retry entry.
 */
function retryPersonaInTurn(key: string, cwd: string): Promise<RestartRetryOutcome> {
  return runRestartRetryInTurn(key, cwd, (k) => personaRetryBlockCause(k) !== undefined, personaRetryBlockCause)
}

/**
 * A clear the after-clear sequence's run follows: `run`, the one job to run
 * inside the persona's lifecycle serializer turn (never rejects), and
 * `release`, which ends the persona's active hold when the run will never
 * run (the run releases it itself when it ends). Both are idempotent.
 */
interface LatchClearRun {
  readonly run: () => Promise<LatchClearSequenceOutcome>
  readonly release: () => void
}

/**
 * The clear of persona `key` with `reason` and what follows it at once
 * the clear entry (`deps.clear`: one recovery post, the
 * episode ended, the re-check timer stopped, one line); for an unlatched
 * persona nothing more (undefined). Otherwise the persona's working-row
 * evidence is forgotten (`forgetWorkingRowEvidence`: a released persona
 * starts with none) and the persona is held active (`holdRestartActive`)
 * until the run ends, so the health tick, which skips an active persona
 * before any read, reads nothing of its row before the run's `find-missing`;
 * and the run is answered, unstarted. Synchronous; never throws.
 */
function clearForSequence(key: string, reason: LatchRecoveryReason, deps: LatchClearSequenceDeps, findMissingFirst: boolean): LatchClearRun | undefined {
  if (!deps.clear(key, reason)) return undefined
  return holdForSequence(key, deps, findMissingFirst)
}

/**
 * What follows a clear that cleared (`clearForSequence`): the persona's
 * working-row evidence forgotten, the persona held active, and its run
 * answered, unstarted. Synchronous.
 */
function holdForSequence(key: string, deps: LatchClearSequenceDeps, findMissingFirst: boolean): LatchClearRun {
  const release = holdRestartActive(key)
  let ran: Promise<LatchClearSequenceOutcome> | undefined
  return {
    run: () => {
      ran ??= runOutsideAttempts(() => afterLatchCleared(key, deps, findMissingFirst)).finally(release)
      return ran
    },
    release,
  }
}

/** `deps.log(line)`, a throw swallowed. */
function logLatchClear(deps: LatchClearSequenceDeps, line: string): void {
  try {
    deps.log(line)
  } catch {
    /* a failing log changes nothing the sequence does */
  }
}

/**
 * A clear by hand's reset of persona `key`'s restart failure count
 * (`deps.resetRestartFailures`), called once its
 * clear has cleared a latch: absent, nothing; a throw is logged
 * (`latchClearRestartResetFailedLine`) and swallowed, so the clear's answer
 * and the run after it are unchanged. Never throws.
 */
function resetRestartFailuresAfterClear(key: string, deps: LatchClearSequenceDeps): void {
  if (deps.resetRestartFailures === undefined) return
  try {
    deps.resetRestartFailures(key)
  } catch (thrown) {
    logLatchClear(deps, latchClearRestartResetFailedLine(keyRef(key), describeThrownValue(thrown)))
  }
}

/**
 * What a clear by hand answers (`runLatchClearSequence`), in two parts:
 *   - `cleared` settles once the job's clear has run in the persona's
 *     lifecycle serializer turn, with whether the persona was latched, and
 *     keeps that answer whatever the job does next; it rejects when the job
 *     could not be submitted or the serializer rejected it before it ran
 *     (nothing cleared or posted), and when the clear threw (no answer);
 *   - `done` settles with what the whole job did once it has ended (never
 *     rejects).
 * A caller may await `cleared` alone: the job runs to its end whether or not
 * anyone awaits either part, and a rejected `cleared` nobody awaits is no
 * unhandled rejection.
 */
export interface LatchClearSequenceAnswer {
  readonly cleared: Promise<boolean>
  readonly done: Promise<LatchClearSequenceOutcome>
}

/**
 * The clear by hand of persona `key` with `reason` and the after-clear
 * sequence that follows it, through
 * `clearAndRecover` (`buildLatchRecheck`). One job is submitted through the
 * persona's serializer (`deps.serialize`), outside every launch or recovery
 * attempt and every latch re-check (`runOutsideAttempts`), so no re-check
 * scope or permit carries into it; nothing is cleared before its turn comes,
 * so a clear behind a running re-check round waits for that round (and the
 * run it owes) and finds the latch as the round left it. Never awaited from
 * inside the persona's serializer turn: the job waits for that turn.
 *
 * The job, in its turn, in order:
 *   0. the clear (`deps.clear`): one recovery post, the episode ended, the
 *      re-check timer stopped, one line; then, for a persona it cleared, the
 *      restart failure count and cap-notified latch reset
 *      (`deps.resetRestartFailures`, a throw logged and swallowed), so the
 *      restart cap does not refuse step 3's retry; then `cleared` settles;
 *      then the working-row evidence forgotten and the persona held active
 *      (`holdForSequence`). An unlatched persona gets nothing more: no call,
 *      no post, no timer change, no reset and no hold (`not-latched`,
 *      `cleared` false);
 *   1. a persona not in the applied configuration gets no call
 *      (`not-applied`); a persona latched again meanwhile gets none either
 *      (`relatched`);
 *   2. unless `options.findMissingFirst` is false, one bypassing
 *      `find-missing` (`bypassingFindMissingSweep`, no next-step `get`), as a
 *      recovery attempt of the persona (`runInAttempt`), before anything
 *      next reads its row. Its post-run `get` of the persona's row, when the
 *      run lists it in `unverified_ids`, latches it again on a
 *      `provenance_conflict` note still present, with a new post
 *      (`relatched`: no retry). A refusal (UNAVAILABLE, ENVIRONMENT, CONFIG,
 *      UNCLASSIFIED) stops that attempt with no launch: being inside the
 *      attempt, its answer arms the persona's retry timer and raises its
 *      outage as its class says (`find-missing-refused`). A result or any
 *      other failure goes on;
 *   3. the persona retried at once, in the same turn: one run of the restart
 *      path's decision through the in-turn retry entry (`deps.retryAtOnce`),
 *      with the retry entry's gates (latched, held, "blocks a retry", the
 *      restart cap, which a persona whose count step 0 reset is below) and
 *      accounting, which arms the retry timer for a
 * `pending` row or starts the live-row sequence for a
 * retired key's row as its decision says (`retried`).
 * From the clear to the job's end the persona is held active
 * (`holdRestartActive`), and the hold is released once on every path, a
 * throw inside the job included. A job that cannot be submitted, or that the
 * serializer rejects before it ran, clears nothing and posts nothing:
 * `cleared` rejects with the thrown value and `done` answers `retry-failed`
 * with one line. A clear that throws answers nothing: `cleared` rejects with
 * the thrown value, nothing runs after it, and `done` answers `retry-failed`
 * with one line. A throw after the clear answered leaves `cleared` with that
 * answer, and `done` answers `retry-failed` with one line. One line per step
 * after the clear. Never throws.
 *
 * [slack] latch-clear: <ref> is not in the applied configuration — no find-missing and no retry after its latch cleared
 * [slack] latch-clear: <ref> is latched again before the run that follows its clear — nothing is called for it
 * [slack] latch-clear: the bypassing find-missing after <ref>'s latch cleared was refused — no launch in this attempt; the persona is left to its retry timer
 * [slack] latch-clear: <ref> is latched again after the bypassing find-missing that followed its clear — no retry
 * [slack] latch-clear: <ref>'s retry at once after its latch cleared answered <outcome>
 * [slack] latch-clear: <ref>'s retry at once after its latch cleared failed: <error>
 * [slack] latch-clear: the run after <ref>'s latch cleared could not be run in its serializer turn: <error>
 * [slack] latch-clear: the clear of <ref> failed: <error> — nothing runs after it
 * [slack] latch-clear: the run after <ref>'s latch cleared failed: <error>
 * [slack] latch-clear: the reset of <ref>'s restart failure count after its clear by hand failed: <error>
 *
 * (one builder each: `latchClearNotAppliedLine`, `latchClearRelatchedBeforeRunLine`,
 * `latchClearFindMissingRefusedLine`, `latchClearRelatchedAfterFindMissingLine`,
 * `latchClearRetryAnsweredLine`, `latchClearRetryFailedLine`,
 * `latchClearNotRunInTurnLine`, `latchClearClearFailedLine`,
 * `latchClearRunFailedLine`, `latchClearRestartResetFailedLine`).
 */
export function runLatchClearSequence(
  key: string,
  reason: LatchRecoveryReason,
  deps: LatchClearSequenceDeps,
  options: LatchClearSequenceOptions = {},
): LatchClearSequenceAnswer {
  const findMissingFirst = options.findMissingFirst !== false
  let settleCleared: (latched: boolean) => void = () => {}
  let failCleared: (thrown: unknown) => void = () => {}
  const cleared = new Promise<boolean>((resolve, reject) => {
    settleCleared = resolve
    failCleared = reject
  })
  // A caller that awaits only `done` leaves no unhandled rejection behind.
  cleared.catch(() => {})
  // Set once the clear has answered: from then on `cleared` is settled with
  // that answer, and a later failure is the run's, not the submission's.
  let clearRan = false
  const afterClearFailed = (thrown: unknown): LatchClearSequenceOutcome => {
    logLatchClear(deps, latchClearRunFailedLine(keyRef(key), describeThrownValue(thrown)))
    return { kind: LATCH_CLEAR_SEQUENCE_RETRY_FAILED }
  }
  const job = (): Promise<LatchClearSequenceOutcome> =>
    runOutsideAttempts(async (): Promise<LatchClearSequenceOutcome> => {
      let latched: boolean
      try {
        latched = deps.clear(key, reason)
      } catch (thrown) {
        // The clear answered nothing: whether it cleared is unknown.
        failCleared(thrown)
        logLatchClear(deps, latchClearClearFailedLine(keyRef(key), describeThrownValue(thrown)))
        return { kind: LATCH_CLEAR_SEQUENCE_RETRY_FAILED }
      }
      clearRan = true
      if (latched) resetRestartFailuresAfterClear(key, deps)
      settleCleared(latched)
      if (!latched) return { kind: LATCH_CLEAR_SEQUENCE_NOT_LATCHED }
      let run: LatchClearRun | undefined
      try {
        run = holdForSequence(key, deps, findMissingFirst)
        return await run.run()
      } catch (thrown) {
        return afterClearFailed(thrown)
      } finally {
        // Idempotent: the run's own release has already run when it ended.
        run?.release()
      }
    })
  const notRun = (thrown: unknown): LatchClearSequenceOutcome => {
    if (clearRan) return afterClearFailed(thrown)
    failCleared(thrown)
    logLatchClear(deps, latchClearNotRunInTurnLine(keyRef(key), describeThrownValue(thrown)))
    return { kind: LATCH_CLEAR_SEQUENCE_RETRY_FAILED }
  }
  let done: Promise<LatchClearSequenceOutcome>
  try {
    done = runOutsideAttempts(() => deps.serialize(key, job)).catch(notRun)
  } catch (thrown) {
    done = Promise.resolve(notRun(thrown))
  }
  return { cleared, done }
}

/**
 * The clear by hand the `/clear-latch` route uses: `recheck.clearAndRecover` with the "cleared by hand"
 * reason (`LATCH_RECOVERY_REASON_CLEARED_BY_HAND`), answering only its
 * `cleared` part, whether the persona was latched, once the clear has run in
 * the persona's serializer turn. A clear that cleared a latch has also reset
 * the persona's restart failure count by then (the re-check's
 * `resetRestartFailures`), so the restart cap does not refuse
 * the retry at once of a persona that was at it; one that was not latched
 * resets nothing. The bypassing `find-missing` and the retry that follow run on,
 * unawaited (`done` never rejects). `main()` applies it once to its latch
 * re-check, and the recovery harness to its own, so both clear by hand
 * through the same composition.
 */
export function clearByHandOf(recheck: Pick<LatchRecheck, 'clearAndRecover'>): (key: string) => Promise<boolean> {
  return (key) => recheck.clearAndRecover(key, LATCH_RECOVERY_REASON_CLEARED_BY_HAND).cleared
}

/** The after-clear sequence's run (`runLatchClearSequence`'s steps 1 to 3), in the persona's serializer turn. Never rejects. */
async function afterLatchCleared(key: string, deps: LatchClearSequenceDeps, findMissingFirst: boolean): Promise<LatchClearSequenceOutcome> {
  const found = appliedPersonaOf(deps.appliedConfig, key)
  if (found === undefined) {
    logLatchClear(deps, latchClearNotAppliedLine(keyRef(key)))
    return { kind: LATCH_CLEAR_SEQUENCE_NOT_APPLIED }
  }
  const ref = personaRef(found.persona)
  if (personaLatchedNow(key)) {
    logLatchClear(deps, latchClearRelatchedBeforeRunLine(ref))
    return { kind: LATCH_CLEAR_SEQUENCE_RELATCHED }
  }
  if (findMissingFirst) {
    const sweep = await runInAttempt(key, 'recovery', () => bypassingFindMissingSweep(key, LATCH_CLEAR_SITE))
    if (sweep === FIND_MISSING_REFUSED) {
      logLatchClear(deps, latchClearFindMissingRefusedLine(ref))
      return { kind: LATCH_CLEAR_SEQUENCE_FIND_MISSING_REFUSED }
    }
    if (sweep === FIND_MISSING_LATCHED) {
      logLatchClear(deps, latchClearRelatchedAfterFindMissingLine(ref))
      return { kind: LATCH_CLEAR_SEQUENCE_RELATCHED }
    }
  }
  try {
    const outcome = await (deps.retryAtOnce ?? retryPersonaInTurn)(key, found.persona.working_directory)
    logLatchClear(deps, latchClearRetryAnsweredLine(ref, outcome))
    return { kind: LATCH_CLEAR_SEQUENCE_RETRIED, outcome }
  } catch (thrown) {
    logLatchClear(deps, latchClearRetryFailedLine(ref, describeThrownValue(thrown)))
    return { kind: LATCH_CLEAR_SEQUENCE_RETRY_FAILED }
  }
}

/**
 * The re-check's clear hand-off for one round, over the
 * after-clear sequence's dependencies, called synchronously inside the
 * round:
 *   - a clear that launched nothing (`RECHECK_CLEARS_THAT_LAUNCHED_NOTHING`)
 *     is made at once (`clearForSequence`: the clear, the persona held
 *     active), and its run is handed to `owe`, unstarted: the round's
 *     operation runs it right after the round, in the same serializer turn
 *     and outside the round's scope (`buildLatchRecheck`), so nothing else in
 *     that turn's queue runs between the clear and the run. Step 1's clear
 *     runs one bypassing `find-missing` first; a "launch start not recorded"
 *     latch's clear on `ended` or `missing` (its one bring-up retry) and a
 *     "conflicting labels" latch's clear by its `pending` `read-pane` run
 *     none;
 *   - a clear by a retry that was not refused (a retry at the cadence, a
 *     finished-row retry, a run of the restart path's decision, the single
 *     retry after a cleared probe) is the clear entry only: the retry's own
 *     outcome stands, with no second launch.
 * Never throws.
 */
function createLatchRecheckClearHandOff(deps: LatchClearSequenceDeps, owe: (run: LatchClearRun) => void): LatchRecheckClearHandOff {
  return (key, cleared) => {
    if (!RECHECK_CLEARS_THAT_LAUNCHED_NOTHING.has(cleared.by)) {
      deps.clear(key, cleared.reason)
      return
    }
    const run = clearForSequence(key, cleared.reason, deps, cleared.by === RECHECK_CLEARED_BY_STEP_1)
    if (run !== undefined) owe(run)
  }
}

/**
 * One re-check round for persona `key` as the re-check's timer runs it,
 * inside the persona's serializer turn: the round
 * (`runLatchRecheckRound`), then, when its hand-off made a clear that
 * launched nothing, the after-clear sequence's run, awaited in the same
 * turn. Never rejects.
 */
async function runLatchRecheckRoundThenOwed(key: string, input: LatchRecheckInput, sequenceDeps: LatchClearSequenceDeps): Promise<void> {
  const owed: { run?: LatchClearRun } = {}
  const clearHandOff = createLatchRecheckClearHandOff(sequenceDeps, (run) => {
    owed.run?.release()
    owed.run = run
  })
  try {
    await runLatchRecheckRound(key, {
      latch: input.latch,
      appliedConfig: input.appliedConfig,
      clearHandOff,
      log: input.log,
      ...(input.canRelaunch === undefined ? {} : { canRelaunch: input.canRelaunch }),
      ...(input.isAtCap === undefined ? {} : { isAtCap: input.isAtCap }),
    })
  } finally {
    if (owed.run !== undefined) await owed.run.run()
  }
}

// ---------------------------------------------------------------------------
// The re-check's production dependencies
// ---------------------------------------------------------------------------

/** What `buildLatchRecheck` composes the re-check from. */
export interface LatchRecheckInput {
  /** The server's one latch. */
  readonly latch: Pick<ConflictLatch, 'isLatched' | 'record' | 'forget' | 'addSetObserver' | 'setProbeDropped'>
  /** The re-check timers' clock (the system clock in production). */
  readonly clock: LatchRecheckClock
  /** The interval between a persona's rounds; `LATCH_RECHECK_INTERVAL_MS` when absent (the test-only override block sets it). */
  readonly intervalMs?: number
  /** The one persona lifecycle serializer's submit (`PersonaSerializer.run`). */
  readonly serialize: <T>(key: string, operation: () => T | Promise<T>) => Promise<T>
  /** The applied configuration now, read at each round. */
  readonly appliedConfig: () => PersonaConfig | null | undefined
  /** Where the re-check's lines go. */
  readonly log: (line: string) => void
  /** The server's notice episodes (the latch notices'), for the clear's recovery post and episode end (clear). */
  readonly episodes: ConflictNoticeEpisodes
  /**
   * The server's relaunch gate (`createPersonaRelaunchGate`, the restart
   * path's `canRestart`), asked before each of a round's
   * launches (`LatchRecheckRoundDeps.canRelaunch`). Absent, no persona is
   * refused by it.
   */
  readonly canRelaunch?: (key: string) => boolean
  /**
   * The restart cap query (`isAtCap(key, RESTART_FAILURE_CAP)`,
   * `src/backoff.ts`), asked first before each of a round's
   * launches and its run of the restart path's decision
   * (`LatchRecheckRoundDeps.isAtCap`). Absent, no persona is at the cap.
   */
  readonly isAtCap?: (key: string) => boolean
  /**
   * The reset of a persona's restart failure count, the count `isAtCap`
   * reads (`forgetFailures`, `src/backoff.ts`),
   * handed to the clear by hand only (`clearAndRecover`,
   * `LatchClearSequenceDeps.resetRestartFailures`): a clear by hand that
   * clears a latch resets the count before its retry at once. The re-check's
   * own clears never reset it. Absent, a clear by hand resets nothing.
   */
  readonly resetRestartFailures?: (key: string) => void
}

/** The re-check as built: its timers, the one clear entry and the after-clear sequence over it. */
export interface LatchRecheck extends LatchRecheckController {
  /**
   * The one clear entry (`createLatchClear` over the latch, the notice
   * episodes and these timers' stop): every clear goes through it.
   */
  readonly clear: LatchClear
  /**
   * The clear by hand and its after-clear sequence (`runLatchClearSequence`)
   * over `clear`, with its bypassing `find-missing` first and the restart
   * failure count's reset (`LatchRecheckInput.resetRestartFailures`) after a
   * clear that cleared a latch: for a clear by hand, with
   * `LATCH_RECOVERY_REASON_CLEARED_BY_HAND` (`clearByHandOf`). One job
   * through the persona's serializer, the clear its first step; answers
   * `cleared` once the clear (and its reset) has run in that turn and `done`
   * once the job has ended. Never awaited from inside the persona's
   * serializer turn.
   */
  readonly clearAndRecover: (key: string, reason: LatchRecoveryReason) => LatchClearSequenceAnswer
}

/**
 * The re-check's production composition, built once
 * per server: `main()` and the recovery harness both call it, so the re-check
 * runs identically in both. It builds the re-check timers
 * (`createLatchRecheckController`) over `input.clock`, the latch's own
 * query and the one persona serializer, each round being
 * `runLatchRecheckRound` with:
 *   - step 1's reads through the shared own-row reads (`readPersonaOwnRow`,
 *     `readPersonaOwnRowStatus`), with their latch rules;
 *   - the probe and the lap `read-pane` through the outage wrapper with the
 *     one-line count, a cleared probe's bypassing `find-missing` through
 *     `bypassingFindMissingSweep`;
 *   - the retries through the one handler each (`plainSpawnOutcomeAt`,
 *     `reuseSpawnForPersona`, `resumeAtSite`), each behind the restart cap
 *     (`input.isAtCap`), the relaunch gate (`input.canRelaunch`), the held
 *     gate and the old-life hold step, and the run of the restart path's
 *     decision through `runRestartWorkInTurn` with the re-check's permit,
 *     behind the restart cap;
 *   - the no-information scope (`runInLatchRecheck`), the latch's CONFLICT
 *     and unusable-name entries for a relatch, its probe-dropped mark, and
 *     the CONFIG outage raised by the wrapper;
 *   - the clear hand-off (`createLatchRecheckClearHandOff`): the one clear
 *     entry (`createLatchClear` over the latch, `input.episodes` and this
 *     controller's stop of the persona's timer) and, after a clear that
 *     launched nothing, the after-clear sequence's run
 *     (`runLatchRecheckRoundThenOwed`), right after the round in the same
 *     serializer turn, its retry through `runRestartRetryInTurn`; these
 *     clears leave the restart failure count as it is.
 * Answers the controller with the clear entry and the after-clear sequence
 * (`LatchRecheck`), the latter for a clear by hand, the only one handed the
 * restart failure count's reset (`input.resetRestartFailures`); the caller binds its observer to the latch
 * (`bindLatchRecheck`) after the holds and the notice, stops a persona's
 * timer wherever it forgets the persona's latch at a teardown, and calls
 * `stopAll` at shutdown. The builder reads nothing and starts nothing when
 * called.
 */
export function buildLatchRecheck(input: LatchRecheckInput): LatchRecheck {
  let controller: LatchRecheckController | undefined
  const clear = createLatchClear({
    latch: input.latch,
    episodes: input.episodes,
    stopTimer: (key) => {
      controller?.stop(key)
    },
    log: input.log,
  })
  const sequenceDeps: LatchClearSequenceDeps = { clear, appliedConfig: input.appliedConfig, serialize: input.serialize, log: input.log }
  // Only the clear by hand resets the restart failure count: the re-check's
  // own clears get `sequenceDeps`, which carries no reset.
  const byHandDeps: LatchClearSequenceDeps =
    input.resetRestartFailures === undefined ? sequenceDeps : { ...sequenceDeps, resetRestartFailures: input.resetRestartFailures }
  controller = createLatchRecheckController({
    clock: input.clock,
    intervalMs: input.intervalMs,
    isLatched: (key) => input.latch.isLatched(key),
    serialize: input.serialize,
    round: (key) => runLatchRecheckRoundThenOwed(key, input, sequenceDeps),
    log: input.log,
  })
  return {
    ...controller,
    clear,
    clearAndRecover: (key, reason) => runLatchClearSequence(key, reason, byHandDeps),
  }
}

// ---------------------------------------------------------------------------
// The forced-launch seams: a `resume` and a reuse
// spawn forced through CSCB's own launch path, for
// tests/integration/fixtures/fmk-driver.ts only
// ---------------------------------------------------------------------------

/** The head of the forced-launch seams' own lines. */
const FORCED_LAUNCH_LOG_PREFIX = '[slack] forced-launch:'

/** What the forced-launch seams' lines call the forced `resume`. */
const FORCED_RESUME_WHAT = 'forced resume'

/** What the forced-launch seams' lines call the forced reuse spawn. */
const FORCED_REUSE_SPAWN_WHAT = 'forced reuse spawn'

/** How one launch call of a persona settled, as `launchCallWithWindow` tells a forced-launch seam's observer. */
type ForcedLaunchSettled = { readonly threw: false } | { readonly threw: true; readonly error: unknown }

/**
 * The forced-launch seams' observers, by persona key: each is told how every
 * launch call of its persona settled while its seam runs
 * (`launchCallWithWindow`), and keeps the first, the forced call's own. Set
 * and removed only by the seams (`runForcedLaunch`); empty otherwise.
 */
const forcedLaunchObservers = new Map<string, (settled: ForcedLaunchSettled) => void>()

/** Tell persona `key`'s forced-launch observer, when one is set, how a launch call settled. Never throws. */
function tellForcedLaunchObserver(key: string, settled: ForcedLaunchSettled): void {
  try {
    forcedLaunchObservers.get(key)?.(settled)
  } catch {
    /* an observer only records */
  }
}

/** A forced launch call's own error, as CSCB classified it. Every text is token-safe. */
export interface ForcedLaunchError {
  /**
   * The error's name: an agent-director error's `errName`
   * (`ErrUnknownErrorName` for an unknown one), another error's `name`, when
   * it is a short identifier (`isSafeIdentifier`); `unknown` otherwise.
   */
  readonly name: string
  /** CSCB's class for it (`classifyAdError`). */
  readonly errorClass: AdErrorClass
  /**
   * Its description, rendered on one line, redacted and capped
   * (`renderLogMessageText`): agent-director's `errDescription` (for an
   * `ErrUnknownErrorName`, the envelope's `err_description` when it has one),
   * or another error's message; empty when it has none.
   */
  readonly description: string
  /** `unknownName` of an `ErrUnknownErrorName`, when it is a short identifier. */
  readonly unknownName?: string
}

/** What a forced-launch seam (`_forceResumeForPersona`, `_forceReuseSpawnForPersona`) answers. */
export interface ForcedLaunchOutcome {
  /**
   * Whether the forced launch call was made. False when a launch of the
   * persona was already in flight in this process (`result` is that launch's),
   * when its `claude_config_dir` did not resolve (`deferred`) and in a dry run
   * (`no-op`).
   */
  readonly called: boolean
  /** The production path's answer for the launch, `retrying` in place of `failed` when the attempt armed the retry timer (`retryingWhenArmed`). */
  readonly result: SpawnPersonaResult
  /** The forced call's own error; absent when the call returned success or was not made. */
  readonly error?: ForcedLaunchError
  /** Whether the result was counted as one launch failure (`countLaunchOutsideRestartWork`: `failed`, not stopping, marked `countedClass`). */
  readonly counted: boolean
  /** Whether the persona is latched once the launch settled: the result is `latched`, or the installed latch answers it latched (`personaLatchedNow`). */
  readonly latched: boolean
}

/** The forced call's error (`ForcedLaunchError`) from the value it threw. Never throws. */
function forcedLaunchErrorOf(value: unknown): ForcedLaunchError {
  const { errorClass } = classifyAdError(value)
  let name = 'unknown'
  let description = ''
  let unknownName: string | undefined
  try {
    if (value instanceof AgentDirectorError) {
      if (isSafeIdentifier(value.errName)) name = value.errName
      description = renderLogMessageText(value.errDescription)
      if (isAdErrorInstance(value, ErrUnknownErrorName)) {
        if (isSafeIdentifier(value.unknownName)) unknownName = value.unknownName
        const envelope: unknown = value.envelope
        const reported = typeof envelope === 'object' && envelope !== null ? (envelope as { err_description?: unknown }).err_description : undefined
        const rendered = renderLogMessageText(reported)
        if (rendered !== '') description = rendered
      }
    } else if (value instanceof Error) {
      if (isSafeIdentifier(value.name)) name = value.name
      description = renderLogMessageText(value.message)
    }
  } catch {
    /* a throwing property read keeps what was read before it */
  }
  return unknownName === undefined ? { name, errorClass, description } : { name, errorClass, description, unknownName }
}

/**
 * A collision met inside a forced launch (the forced reuse spawn's, the
 * no-transcript step's reuse after the forced `resume`, or the plain spawn
 * after its `ErrSpawnNotFound`): the row
 * is live, so nothing was launched. As at a site that ends its attempt on a
 * collision, no get-then-act and no further call: the persona's retry timer
 * armed with the collision cause (`reportReuseCollisionAtSite`), one line,
 * `retrying`. Nothing is counted or posted. Never throws.
 *
 * [slack] forced-launch: the <what> of <ref> collided with a live row — nothing launched; answering retrying, the retry timer <is armed|could not be armed> (cause=collision)
 */
function forcedLaunchCollided(key: string, ref: string, what: string): SpawnPersonaResult {
  const armed = reportReuseCollisionAtSite(key)
  console.error(
    `${FORCED_LAUNCH_LOG_PREFIX} the ${what} of ${ref} collided with a live row — nothing launched; answering retrying, the retry timer ${armed ? 'is armed' : 'could not be armed'} (cause=${UNAVAILABLE_RETRY_CAUSE_COLLISION})`,
  )
  return { key, action: SPAWN_ACTION_RETRYING }
}

/**
 * One forced launch of persona `persona` (`what` names it in the lines),
 * made by `call` with its reference, as
 * every launch outside the restart work is made (`latchRecheckLaunch`,
 * `sequenceLaunchAttempt`), with no gate that would decide against it: a
 * launch already in flight for the persona in this process is joined, with
 * no call (`called` false, its result); a `claude_config_dir` that does not
 * resolve goes to the deferral hook and answers `deferred`, and a dry run
 * answers `no-op`, each with no call. Otherwise the earlier row's deferrals are forgotten, as at any launch, one line is logged,
 * and the call runs as a launch attempt (`runInAttempt`, `retrying` in place
 * of `failed` when the attempt armed the retry timer), registered as the
 * persona's launch in flight, and its result is counted as a launch outside
 * the restart work's (`countLaunchOutsideRestartWork`). The persona's
 * forced-launch observer records how the first launch call settled, which is
 * the forced call: its error, when it threw, is classified into the answer.
 * Never throws.
 *
 *   [slack] forced-launch: <what> of <ref> — no row state decides it (a test seam for tests/integration/fixtures/fmk-driver.ts)
 */
async function runForcedLaunch(
  persona: Persona,
  what: string,
  call: (ref: string) => Promise<SpawnPersonaResult>,
): Promise<ForcedLaunchOutcome> {
  const { key } = persona
  const ref = personaRef(persona)
  const latchedAfter = (result: SpawnPersonaResult): boolean => result.action === 'latched' || personaLatchedNow(key)
  const inFlight = inFlightLaunches.get(key)
  if (inFlight) {
    console.error(`${FORCED_LAUNCH_LOG_PREFIX} launch already in flight for ${ref} — no ${what}; joining it`)
    const joined = await inFlight
    return { called: false, result: joined, counted: false, latched: latchedAfter(joined) }
  }
  const configDir = checkLaunchConfigDir(persona)
  if (!configDir.ok) {
    deferLaunchForConfigDir(persona, configDir)
    const deferred = deferredResult(persona, configDir)
    return { called: false, result: deferred, counted: false, latched: latchedAfter(deferred) }
  }
  if (isDryRun()) {
    console.error(`[slack] dry-run: skipping the ${what} of ${ref} cwd=${persona.working_directory}`)
    const skipped: SpawnPersonaResult = { key, action: 'no-op' }
    return { called: false, result: skipped, counted: false, latched: latchedAfter(skipped) }
  }
  endPromptRowDeferral(key)
  const seen: { settled?: ForcedLaunchSettled } = {}
  const observer = (settled: ForcedLaunchSettled): void => {
    if (seen.settled === undefined) seen.settled = settled
  }
  forcedLaunchObservers.set(key, observer)
  console.error(`${FORCED_LAUNCH_LOG_PREFIX} ${what} of ${ref} — no row state decides it (a test seam for tests/integration/fixtures/fmk-driver.ts)`)
  const launch = runInAttempt(key, 'launch', async (attempt) => retryingWhenArmed(await call(ref), attempt))
  inFlightLaunches.set(key, launch)
  let result: SpawnPersonaResult
  let counted: boolean
  try {
    result = await launch
    counted = sequenceLaunchCounted(result)
    countLaunchOutsideRestartWork(key, ref, result, FORCED_LAUNCH_LOG_PREFIX)
  } finally {
    if (forcedLaunchObservers.get(key) === observer) forcedLaunchObservers.delete(key)
    if (inFlightLaunches.get(key) === launch) {
      inFlightLaunches.delete(key)
      cancelledLaunchWaits.delete(key)
    }
  }
  const { settled } = seen
  const base = { called: settled !== undefined, result, counted, latched: latchedAfter(result) }
  return settled?.threw === true ? { ...base, error: forcedLaunchErrorOf(settled.error) } : base
}

/**
 * Test seam, for `tests/integration/fixtures/fmk-driver.ts` only (
 * scenarios 5 and 25): one `resume` of persona
 * `persona`'s own row (`cscb_<key>`) whatever its state, with no state check
 * deciding whether to resume and nothing read of the row first. No
 * production path calls it.
 *
 * It runs as `runForcedLaunch` runs a launch, through the production
 * `resume` path: the one `resume` outcome
 * handler (`resumeAtSite`) with the plain spawn's parameters
 * (`buildSpawnParams`), which makes the call through `launchPrepared`
 * (the launch-call window, spawn detection with its outage
 * reports by class) and handles every answer by class as at any `resume`
 * site, with nothing read before it (`NOTHING_READ`: a CONFLICT or UNUSABLE
 * NAME latches after the one latch-time `status` read). Its site's own rows:
 *   - `ErrSpawnNotResumable`: as the latch re-check's `resume` site, no
 *     re-read, nothing killed or launched; the lost-race cause armed
 *     (`reportLostRaceAtSite`), one line, `retrying`: not counted, not
 * posted;
 *   - a no-transcript answer: the no-transcript step's reuse spawn of the
 * same id (`noTranscriptReuse`), as at every
 *     `resume` site, told the forced launch's name (`FORCED_RESUME_WHAT`),
 *     which its success line gives as the reason nothing was read when no
 *     diagnosis read the row;
 *   - `ErrSpawnNotFound`: the handler's one plain spawn of the same id
 * ; a collision of it, or of the no-transcript reuse,
 *     ends the launch (`forcedLaunchCollided`);
 *   - a DIRECTORY failure is marked `countedClass`, as at every launch
 *     outside the restart work.
 * Nothing here deletes, kills or sets `include_finished`, and it adds no
 * agent-director call to the ones that path makes. Answers the launch's
 * outcome (`ForcedLaunchOutcome`), with the `resume`'s own error when it
 * threw. Never throws.
 *
 * [slack] forced-launch: ErrSpawnNotResumable <description> on the forced resume of <ref> — nothing is read, killed or launched; answering retrying, no spawn-failure notice, nothing counted; the retry timer <is armed|could not be armed> (cause=spawn-not-resumable-lost-race)
 */
export function _forceResumeForPersona(persona: Persona, config: PersonaConfig): Promise<ForcedLaunchOutcome> {
  const { key } = persona
  return runForcedLaunch(persona, FORCED_RESUME_WHAT, (ref) => {
    return resumeAtSite<SpawnPersonaResult>({
      persona,
      isStartup: false,
      ref,
      lastRead: NOTHING_READ,
      runningAgent: undefined,
      config,
      head: FORCED_LAUNCH_LOG_PREFIX,
      marksDirectoryCounted: true,
      noTranscript: async (err) => {
        console.error(
          `${FORCED_LAUNCH_LOG_PREFIX} ${describeAgentDirectorFailure(err)} on the ${FORCED_RESUME_WHAT} of ${ref} — a reuse spawn of the same id follows; nothing is deleted`,
        )
        const reused = await noTranscriptReuse(persona, config, err, {
          isStartup: false,
          lastRead: NOTHING_READ,
          retiredAtStart: undefined,
          forcedWhat: FORCED_RESUME_WHAT,
        })
        return isReuseSpawnCollided(reused) ? forcedLaunchCollided(key, ref, REUSE_SPAWN_WHAT) : reused
      },
      notResumable: (err) => {
        const armed = reportLostRaceAtSite(key)
        console.error(
          `${FORCED_LAUNCH_LOG_PREFIX} ${describeAgentDirectorFailure(err)} on the ${FORCED_RESUME_WHAT} of ${ref} — nothing is read, killed or launched; answering retrying, no spawn-failure notice, nothing counted; the retry timer ${armed ? 'is armed' : 'could not be armed'} (cause=${UNAVAILABLE_RETRY_CAUSE_LOST_RACE})`,
        )
        return Promise.resolve({ key, action: SPAWN_ACTION_RETRYING })
      },
      plainSpawnCollided: () => Promise.resolve(forcedLaunchCollided(key, ref, RESUME_NOT_FOUND_SPAWN_WHAT)),
    })
  })
}

/**
 * Test seam, for `tests/integration/fixtures/fmk-driver.ts` only (
 * scenarios 8 and 25): one reuse spawn
 * (`reuse_finished`) of persona `persona`'s own id, whatever its row, with
 * nothing read of the row first. No production path calls it.
 *
 * It runs as `runForcedLaunch` runs a launch, through the one reuse launch
 * (`reuseSpawnForPersona`): its `claude_config_dir`
 * check, the parameters `buildSpawnParams` gives with only `reuse_finished`
 * added, the call through the
 * launch-call window and spawn detection, and outcome table by
 * class (`reuseSpawnFailedAt`: `ErrInvalidFlags` takes the version re-check
 * and the hold decision; a CONFLICT or UNUSABLE NAME latches after the one
 * latch-time `status` read, `lastRead` being `NOTHING_READ`; UNAVAILABLE,
 * ENVIRONMENT, CONFIG and UNCLASSIFIED are refusals; LAUNCH FAILURE and
 * DIRECTORY are counted). Its collided answer ends the launch
 * (`forcedLaunchCollided`). Nothing here deletes, kills or sets
 * `include_finished`, and it adds no agent-director call to the ones that
 * path makes. Answers the launch's outcome (`ForcedLaunchOutcome`), with the
 * reuse spawn's own error when it threw. Never throws.
 */
export function _forceReuseSpawnForPersona(persona: Persona, config: PersonaConfig): Promise<ForcedLaunchOutcome> {
  return runForcedLaunch(persona, FORCED_REUSE_SPAWN_WHAT, async (ref) => {
    const reused = await reuseSpawnForPersona(persona, config, { isStartup: false, lastRead: NOTHING_READ, forcedWhat: FORCED_REUSE_SPAWN_WHAT })
    return isReuseSpawnCollided(reused) ? forcedLaunchCollided(persona.key, ref, REUSE_SPAWN_WHAT) : reused
  })
}
