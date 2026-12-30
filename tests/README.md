# Tests

`claude-slack-channel-bots` has four kinds of tests:

| Kind | Where | Run by |
|---|---|---|
| Unit suite | `tests/*.test.ts`, `tests/integration/*.test.ts` | `bun test`, on a dev box |
| Docker integration suite | `tests/integration/test-*.sh`, `tests/runner.sh`, `tests/ci-durations.tsv`, `docker/` | `/ci`: the host runner `scripts/ci-run.ts` builds the run's own test image (a run-private tag, pinned by its image ID) and runs the scripts in up to 6 shard containers from it |
| Real-agent heavy leg | `tests/real-agent/`, `scripts/real-agent-matrix.ts` | Explicit local Docker matrix run; separate from `/ci` |
| Live acceptance plan | `testplans/live-acceptance.md` | an operator, by hand, on a test host and test Slack workspace; or `/ci-live` (`ci-live/`), in a throwaway container against the test workspace |

Conventions for unit tests are in `docs/testing-guide.md`; this file covers how
to run each kind safely and how the integration suite is laid out.

## Pinned AD release and uncertain-input coverage

The base `cscb-ci-base:v23` pins Bun `1.4.4` and AD runtime and client `0.22.0`
independently of the retained Phase 1 floor `0.12.0` and the Agent Delivery
and Codex Bots [serving floors](../docs/agent-director.md#delivery-and-reconnect-compatibility).
The [base records](../docker/README.md#what-the-base-holds) cover release commit
`26fb756b36d422d726f8b10771f702ea5e4e81b9`, verified binary, admin and
installer hashes, and separate npm client tarball hash and integrity.
The legacy `0.17.0` fixture fetches and verifies its own installer.

Every `/ci` admission and prepare recheck [fails on lookup, pin, digest or
cached base drift](../docker/README.md#pinned-agent-director-release-check)
without an offline path or override. Candidate builds use the same v23
base. A later pin or base-input change requires another coordinated tag bump.

Epic 3's logical qualification runtime/client is the frozen AD RC satisfying
the Agent Delivery floor, through `/ci --ad-candidate-dist`, while the
committed pins stayed 0.18.8 on v11; the Published-client gate moved them to
the published 0.19.1 on v12, and Epic `t1.dtm.wm`'s integration gate to the
published 0.21.1 on main’s v16. The v23 base pins AD 0.22.0 and uses the
[verified native Codex CLI 0.179.0 release](../docker/README.md#what-the-base-holds).
Keep Codex on the boxes at this exact test version.

**Native qualification is pending.** It requires published agent-director
0.22.0 (`b.xdb`), the login refresh work and fresh Codex CLI 0.179.0
evidence from `t2.1yd.7f.9k` and the Integration gate. A verified install,
dry plan or synthetic test cannot establish a native PASS.

The frozen-RC run must prove the revised scripts'
assertions; retain each invocation's code/package, runtime/client and native
identities, verdict and evidence location with the gate records. See [candidate qualification](../docs/testing-guide.md#busy-send-integration-and-candidate-ad)
for complete-population split SELECTIVE evidence and the separate mandatory
Published-client FULL gate, which remains outstanding until its own evidence
exists; pinned-release admission has no bypass.

| Regression files | Evidence |
|---|---|
| `ad-latest.test.ts`, `ad-latest-check.test.ts` | Injected bounded pinned-version GitHub/npm provenance and base-record validation, including pre-release/next acceptance and missing-release refusals; prepare SR-2.8/exit 16. Base image/operation/cause and recovery for Docker-unreachable, absent-base and read failures; bounded causes and signed-in secrecy controls. No network or Docker. |
| `ad-base-record-reader.test.ts` | Production record reader with injected children: immutable-ID validation, exact read/cleanup requests, stderr/exit/output bounds, thrown/rejected read and cleanup, primary-error preservation and byte identity. No Docker process. |
| `ci-run-lifecycle.test.ts`, `ci-live-docker.test.ts`, `ci-ad-runtime.test.ts`, `publish-prepare-changelog.test.ts` | Check the base builder’s single version pin and the live recipe’s checked version and digest. Refuse links, duplicate pins and failed scratch allocation before download or build. Preserve the release-digest, present-base and client-version FAIL artifacts before pack, build or shard start, all base consumers including candidate, and independent client/floor and legacy installer checks. Cached/appearing/built base failures retain image/operation/cause with unchanged exit classes and absent-base build behavior; prepare SR-2.8 refusal/crash precedes Phase 1, and successful SR-2.8 preserves preflight failure propagation. |
| `ad-input-holds.test.ts`, `ad-input-holds-io.test.ts` | Durable uncertainty versus plain crash intents, revision safety, IO/schema faults, no-follow production file access, fresh-session/observed-finished resume release and service callbacks; FIFO IO/load runs in a bounded isolated child process. |
| `server-startup-wiring.test.ts` | Exact-part or matching unexpired reminder proof clears a delivered-item hold. Six real-queue cases retain it for expired/wrong-attempt proof, withdrawal, refusal, pending durability or a blocked writer. |
| `ad-input-notices.test.ts`, `ad-submission-classification.test.ts` | Ruled human-only notice pins/escaping, safe diagnostics and native outcome validation. |
| `ad-submission-reconnect.test.ts`, `ad-submission-delivery.test.ts`, `ad-submission-edge.test.ts` | Ordinary restart recovery without uncertainty evidence; no keys after recorded uncertainty, including failed fresh AD reads and reload after the first durable uncertainty write. Exact late receipts, multipart progress, CAS races, first-write ordering, fresh-session/observed-finished resume release and isolation. Test-18-shaped generic text/Enter refusals retain Enter-only retries without `uncertain`; startup clears old plain intents, and native ambiguous controls stay held. |

Receipt-only custody requires recorded AD uncertainty: a queue
`submission-blocked/ad-input-unconfirmed` or per-persona `uncertain` hold;
invalid/unreadable holds fail closed. Ordinary in-flight `sent` work without
that evidence recovers after reopen through receipt/AD reads, then guarded
recovery Enter and retype/backoff. This includes text-to-Enter crashes and
restarted retry episodes.

Plain text/Enter intents are cleared at startup.

Uncertainty is saved before the queue block and follow-up reads/notices.
A crash before the first successful durable uncertainty write can lose the
evidence and fall back to normal receipt-guarded recovery. A new session or
live resume after observed ended/missing releases held custody into those
guards; same-live-launch CSCB restarts remain held.

The `.released` proof and
`ad-input-launch-finished`/`ad-input-new-launch` reasons preserve that release
across restart without confirming delivery. Keep exact-receipt and reviewed
manual queue recovery separate; see [human recovery](../skills/debug-slack-channel-bots/SKILL.md#uncertain-input-and-retained-delivery).
No pane-text classification or new idle polling supplies proof.

## Live apt fail-over probe

The opt-in [apt fail-over kit](fixtures/apt-failover/README.md) exercises the
real shared helper and real apt in scheduler builds. It is separate from
`bun test` and needs network access during the build, with no credentials or
model environment. See [the helper contract](../docker/README.md#bounded-ubuntu-apt-builds)
for production mirror order and bounds.

From the worktree root, prepare a fresh context under scratch storage:

```sh
apt_probe_root=$(mktemp -d "${TMPDIR:-/tmp}/cscb-apt-probe.XXXXXX")
python3 -B -I tests/fixtures/apt-failover/prepare.py "$apt_probe_root/context"
```

Compare the printed helper SHA-256 with the build's `sha256sum` line. On a
configured scheduler host, submit that context using the installed `jobsched`
command and an allowed channel:

```sh
jobsched submit --context "$apt_probe_root/context" --name apt-failover \
  --channel <allowed-channel-id> --network on --receiver worker \
  --cpus 4 --memory 8g --disk 10g --timeout 1m -- /bin/true
jobsched wait --timeout 9m <job-id>
jobsched results <job-id>
```

Builds always have network; `--network` selects the subsequent run's network.
All assertions run in three Dockerfile RUN steps, so a failed build fails the
probe even though the run command is `/bin/true`. Retain the complete build
log, job ID, helper digest and each scenario's verdict/elapsed time; if wait
expires, wait again for a terminal result.

This cap-driven compatibility probe checks a good-mirror control,
404 → silent → real-mirror rotation (two explicit update-cap timeouts before
attempt 3 succeeds), and 404 → real per-file fall-through within attempt 1
with a fresh package. The stall window exceeds the optional update/download
caps; each winning attempt must reach configure, download-only install and
install-local in order. Its README defines the separate elapsed windows,
outer watchdogs and evidence assertions; use those rather than a single
build-time threshold.

Separate progress/stall and slow-mirror evidence is
needed for the production watchdog and its invocation budget.

The unit cases in `ubuntu-apt-install.test.ts` use the separate
[`live-progress.ts` fixture](fixtures/apt-failover/README.md#controlled-acquisition-unit-fixture)
to drive file growth and apt status records under a controlled clock. They
check soft-share extensions within hard deadlines, forecast rejection,
continued stall enforcement and conditional index retention. These inert
cases establish helper behavior; native apt reuse and slow-mirror throughput
still need scheduler evidence.

Separate `controlledProgressWindow` rows use scripted `controlledWindow`
samples for burst/cache expiry and last-mirror update/install/setup ceilings.
The growth-phase option writes the selected command's lists/archives progress
file after readiness, and ceiling rows require exact budget exhaustion at two
controlled seconds. These rows retain real groups, signals and traversal with
GNU wall timers disabled; elapsed wall-time throughput and GNU timer
enforcement remain outside this coverage.

The same test file checks phase-completion and stderr contracts with inert
apt/curl/dpkg boundaries and real process groups, waits and signals:

| Coverage | Assertions |
|---|---|
| Share-ended mirror retry, exits 0 and 100 | Exact stderr is empty on success or only the exhausted terminal line on exhaustion. |
| Phase-first, tick-first, completion before event registration and completion during sampling | One phase-status collection, no wait repeated for an already-consumed status, and preserved success/failure rotation. |
| Real command exits 127 and injected missing statuses | `phase-wait-failed`, exit 2, no later phase or mirror; event, saved-PID and post-stop collection paths. Unexpected/empty event identities also refuse, and post-verification refusal takes no new cleanup clock sample. |
| Injected supervising-wait diagnostics | Wait diagnostics are withheld while phase stdout/stderr, failed/success records and invalid refusals remain visible. |
| TERM/INT during blocked event waits, event/PID/tick publication and pending-tick cancellation | Original 143/130 exit, stopped real groups, no replacement terminal result or repeated status wait; blocked-event EXIT collects no phase outcome. |
| Real KILL at a controlled hard cap | Raw 137 is collected once and reported as timeout 124 with normal mirror rotation. |

[`wait-observer.sh`](fixtures/apt-failover/wait-observer.sh) supplies per-case
gates and a ledger around the real wait builtin. Only named fault cases alter
its returned status/identity or inject a diagnostic.

The four real-clock EXIT
cases (`kill-refusal`, `kill-signal`, `term-signal`, `tick-signal`) remove that
wait wrapper so its redirection cannot conceal cleanup notices. They check
exact stderr, selected refusal/signal exits and stopped writers; the KILL
cases retain at least five seconds of real grace, with ordinary TERM and
pending native-tick cancellation controls.

[`exit-ownership.sh`](fixtures/apt-failover/exit-ownership.sh) observes cleanup
and resource-cleanup entry without wrapping those functions or changing their
status capture. Three rows re-arm the helper's inherited EXIT action in real
tick, update (with fd 3) and configure (without fd 3) children, then exit them.

Those rows assert parent-only cleanup and group signalling, status-directory
ownership/removal, exact stderr and final success, ordinary phase-failure
rotation and no repeated waits. They cover shell-level inherited actions;
they do not deliver TERM in Bash's fork-to-first-command window or reproduce
the native warning.

Strengthened success, exhaustion, missing-phase-status, group-stop-refusal and
TERM/INT rows preserve the parent's selected status, resource ownership and
removal, terminal-record uniqueness and no repeated waits. Group-stop refusal
disables EXIT and checks one direct parent resource cleanup with no EXIT
cleanup entry; the other traced outcomes check one of each.

The pinning job was inconclusive, and the uninstrumented Bash 5.1.16 proof at
`2b891cc5` failed. Bash source analysis and a deterministic native experiment
identify the production mechanism: a just-forked async helper child receives
TERM before exec, enters inherited EXIT cleanup and emits the native
`wait_for: No record of process` warning from an implicit stale wait. That
experiment identifies its child emitter; the earlier uninstrumented occurrence
has no emitter PID.

The candidate still requires a native fork-gate scheduler result and a new
uninstrumented Ubuntu 22.04 Bash 5.1.16 proof of at least 300 plain plus 300
loaded runs with zero failures, tied to its revision and helper hash. The
native kit holds a real child between fork and exec and delivers TERM there;
neither candidate result exists yet. Local runs, including those with a
PID-namespace/host-`/proc` mismatch, do not replace these proofs or scheduler
cleanup evidence.

Historical evidence: the Main Agent ran job `j20261214194247-f9f1bd` successfully with helper
SHA-256 `f73c2def1a7d4ce690425420e7864d7d0ecf0e0062567dac65f6a8b80e4ccff0`:
control 7 s, rotation 67 s (update exit 124 on attempts 1 and 2, success on
attempt 3), and per-file fall-through 6 s inside attempt 1. This proves those
live paths for that helper and mirror at that time; it does not validate the
current watchdog or production budget. It supplies no `/ci` or TLA
certification, install-error fallback proof, or guarantee that every public
mirror is healthy or the production budgets fit every package set.

## Running the unit suite

Use Bun >=1.4.1 (tested on 1.4.4), jq 1.6 or 1.7.x, and Bash 5.1 or 5.2 (jammy and noble). These jq and Bash versions are development/test expectations. The native-jq cases in `fmk-source-audit.test.ts` select expectations for jq 1.6 or 1.7.x and fail with the prerequisite when jq is missing or another version is found.

After checking the launch HOME, the host-safety preload refuses Bun below 1.4.1 with one stderr message and exit 78, before any test file loads.

Run `bun test` with a scratch HOME and state directory, and with the token
environment variables, `CSCB_PERSONA` and `CLAUDE_CONFIG_DIR` unset, so nothing
can fall back to the real config or credentials:

```sh
S=$(mktemp -d) && env -u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u CSCB_PERSONA \
  -u CLAUDE_CONFIG_DIR HOME=$S SLACK_STATE_DIR=$S/state bun test <files>; rm -rf "$S"
```

Omit `<files>` to run the whole suite. `bun test` does not run the bash
scripts under `tests/integration/`. Which suite covers which module is in
the testing guide's Test File Organization table, and the shared fixtures
under [Factory Functions](../docs/testing-guide.md#factory-functions) and
[Membership fixtures and evidence](../docs/testing-guide.md#membership-fixtures-and-evidence).
Those are the canonical queue/shared-authority input contracts; the inventory
also describes exact byte/shutdown assertions and isolated jq projections.
See [Bounded costs](../docs/testing-guide.md#bounded-costs) for the own-root skew pin.

Readiness Reason coverage stays in the existing unit suites:
`agent-profiles.test.ts` pins profile fixes; `notice-texts.test.ts` checks all
three stuck-launch forms in its single catalogue; `pending-row.test.ts`
drives current post-sweep Agent/reason readings through production recovery
and the real Slack/log-only notifier sinks. Unknown-value redaction and
unchanged ownership, timing, input and call boundaries are checked there;
`shipped-docs.test.ts` checks the matching operator guidance with omission
controls. These injected tests establish no native Codex readiness proof.

Retain the [mapped call-budget checks](../docs/testing-guide.md#agent-director-call-budget-checks),
including Test 32's sliding ten-second and verified-empty-queue limits.

For promise outcomes, use the helpers in
`tests/test-helpers/promise-assertions.ts`; their usage rules are in the
[Assertions guidance](../docs/testing-guide.md#assertions).

During the Agent Delivery overlay window, Compile, Unit Tests, Lint (none)
and commit checks require the Main Agent's uncommitted scratch client overlay,
recorded on Epic 3 Progress: b.7ff before freeze, the exact RC client afterward.
From the Launch implementation commit until the Published-client gate, the
committed lockfile alone cannot Compile this branch. Retain scratch HOME/state
and the normal bunfig host-safety preload; run from this checkout or supply
the preload explicitly as described below. Never commit the overlay or
reinstall over it. The image overlay is a separate runtime/client operation.

`tests/child-env.test.ts` checks that both runtime environment filters remove
Slack credential names and inherited `AGENT_DIRECTOR_INSTANCE_ID`, preserve
ordinary host variables, and limit the daemon marker to its startup handoff.
The caller-ID cases cover each marker option omitted, false and true.
`tests/cli.test.ts` also checks the captured daemon spawn, restart and credentials
environments for caller-ID removal.

Unit checks assert values, bytes, mutation isolation and order; the existing
[Thread Memory performance runs](../docs/testing-guide.md#thread-memory-performance-runs)
measure end-to-end costs and shard memory at scale. The full 0/10,000/100,000-join
unit coverage uses named seed/case hang backstops with measured host headroom,
as [Framework](../docs/testing-guide.md#framework) explains; timeouts are no product budgets.

`runInFakeHome` takes either absolute `modulePath` with `call`/JSON `input`, or
absolute `scriptPath` with optional `args` preserving entry/argv semantics;
both share `home`, optional `stateDir`, explicit `env`, `timeoutMs` and narrow `tools`.
It refuses real/launch homes, filters the child environment and bounds abnormal
exits; verify the same child's `observedHomedir` before status/output, and use
`payloadStdout` to omit the control line retained in raw `stdout`.
The [detailed helper contract](../docs/testing-guide.md#credentials-fixtures-and-leak-checks)
covers defaults, tool isolation and caller scratch cleanup.

The `env … HOME=$S` prefix covers one command only. Give every `bun test`
its own prefix and scratch directory; a second `bun test` chained after the
first (`… bun test a; bun test b`) starts with your own HOME, and the guard
refuses it.

Run `bun test` only from a directory with a `bunfig.toml` that loads the
host-safety preload guard (`tests/test-helpers/host-safety-preload.ts`): the
repository root, `tests/` or `tests/integration/`. Bun reads only the
`bunfig.toml` in the directory `bun test` starts in (it does not search
upward). The repository root and every directory holding a `*.test.ts` file
have one, and `tests/host-safety.test.ts` fails when a directory of test files
lacks it. Started in a directory with no `bunfig.toml` (outside the
repository, or `src/`, say), the run has no guard. Bun resolves a relative
preload path against the directory the run starts in, so each file names the
guard relative to its own directory, with an entry starting `./`, `../` or
`/`. The guard is the first `[test]` preload entry in every file, so no other
preload runs before it.

The guard loads before any test file. It first checks the home the run was
launched with (see When the guard refuses to start, below). It then points
HOME, `SLACK_STATE_DIR` and `XDG_CONFIG_HOME` at a fresh temp directory
(`XDG_CONFIG_HOME` decides where the state directory's default, and so the crontable's, lies), drops every PATH
directory that holds an `agent-director` binary and unsets `TMUX` and
`CLAUDE_CONFIG_DIR`. The rules tests follow on top of it are in
`docs/testing-guide.md`. The tests also build their own temp homes and fake
credentials (see Isolation in that guide).

Install a development tree's dependencies with lifecycle scripts disabled:

```sh
bun install --ignore-scripts
```

CSCB's own `postinstall` is for an operator's install. Run in a development
tree, it leaves `~/.claude/skills/` alone (a checkout, or any tree outside a
`node_modules` directory, is not an installed package), but it still
writes skeleton files under the real HOME (`~/.config/claude-slack-channel-bots/config.json`
and `~/.claude/slack-mcp.json`) when they are missing. With scripts disabled,
`scripts/fixup-bun-cache.ts` (the other half of `postinstall`, which restores
files bun's extraction dropped from `node_modules/`) does not run either; run
`bun scripts/fixup-bun-cache.ts` by hand from the repo root when a dependency
is missing files.

### When the guard refuses to start

Bun fixes `os.homedir()` to the HOME `bun test` was launched with, and the
guard cannot change it. `src/` code that calls `homedir()` directly (the state
directory default (`~/.config/claude-slack-channel-bots`, or under `XDG_CONFIG_HOME`), the Claude
config directory, the default transcript root, `~` expansion, the start gate's
`state.db` path) resolves against that
launch-time home for the whole run. So the guard refuses to start when that
home could reach your real Claude, Slack or agent-director state. It prints
one line and exits with code 78, before any test file loads and before it
creates anything:

```text
host-safety preload: refusing to start: <reason> (launch-time home "<path>"). Start bun test with a scratch HOME and SLACK_STATE_DIR, as tests/README.md shows.
```

A failing test exits 1, so 78 always means the run never started. The reason
says what was wrong with the launch-time home. The guard checks the rules in
this order and reports the first that applies:

| Reason | The launch-time home |
|---|---|
| `launch-home-not-absolute` | is empty or a relative path |
| `launch-home-in-real-home` | is your home directory (your `/etc/passwd` entry) or lies under it, symlinks resolved |
| `launch-home-temp-dir-is-root` | with no `/etc/passwd` entry for your account, is checked against a temp directory (`TMPDIR`, else `/tmp`) that is `/`, symlinks resolved: every path lies under `/`, so the temp-directory rules below would accept any home |
| `launch-home-not-under-temp-dir` | with no `/etc/passwd` entry for your account, does not lie strictly under the temp directory (`TMPDIR`, else `/tmp`), symlinks resolved; the temp directory itself is refused |
| `launch-home-holds-slack-state` | has anything at `.config/claude-slack-channel-bots` (the state directory's default), `.config/cscb` (its default in 0.14.0 and 0.15.0) or `.claude/channels/slack` (its oldest) |
| `launch-home-derived-path-in-real-home` | has a path the code derives from the home (`.claude`, `.claude/channels/slack`, `.claude/projects`, `.claude/skills`, `.claude/slack-mcp.json`, `.config/agent-director` or a file under it, `.config`, `.config/claude-slack-channel-bots`, `.config/claude-slack-channel-bots/crontab` or `.config/cscb`) that leads into your home directory through a symlink, a dangling one included |
| `launch-home-derived-path-not-under-temp-dir` | with no `/etc/passwd` entry for your account, has one of those paths leading out of the temp directory |
| `launch-home-holds-agent-director` | has `.config/agent-director` or the standard agent-director install path |

The guard reads your home from the first `/etc/passwd` line whose user ID
field is exactly yours. "No `/etc/passwd` entry" covers a file it cannot
read, no line for your user ID, and a first line for it that is malformed
(fewer than seven fields, or an empty or relative home); a later line for the
same user ID is never used. The guard then cannot tell where your home is, so
it fails closed: the temp directory must not be `/`, and the launch-time home,
and every path the code derives from it, must lie strictly under it.

The temp-directory rules cannot tell your home from a scratch one when the
temp directory is another ancestor of your home (`TMPDIR=/home`, say). Your
home then passes them and is refused only when it holds Slack state or an
agent-director install. With no `/etc/passwd` entry, leave `TMPDIR` unset or
point it at a directory that holds no home.

To fix any of them, launch again with a new, empty scratch HOME, as the
command above shows. `mktemp -d` makes it under `TMPDIR` (else `/tmp`). When
`TMPDIR` lies under your home directory (or is a symlink into it), that HOME
is refused as `launch-home-in-real-home`: point `TMPDIR` at a directory
outside your home, or unset it to use `/tmp`, then launch again. Do the same
for `launch-home-temp-dir-is-root`, when `TMPDIR` resolves to `/`. Never reuse a
real or long-lived home, and never work around the guard. Started with a new
scratch HOME, every `homedir()` path lands in `$S`, never in the real
`~/.claude/`, `~/.claude/channels/slack/` and `~/.config/cscb/` (the old state directories), `~/.config/claude-slack-channel-bots/` or
`~/.config/agent-director/`.

## Docker integration suite

The Bash scenarios install the packed package in a disposable container.
Ordinary scenarios use a stub `claude` and usually start the server in dry
run. Tests 0, 10, 12, 29 and 70 use a live server with the loopback Slack
stub, while Test 4 runs its driver under the stub `claude` without a server.

Every full `/ci` run includes [ten real Claude gates](#real-claude-gate-and-heavy-legs)
(Tests 32–40 and 71) and [Codex Test 41](#codex-gate-and-heavy-ai).
The Claude gates use a live server and the Slack stub. Test 41 checks D1
receipts without either.

Of the discovered `-fmk-real-` scripts, only [Test 78](#serving-codex-bot-test-78)
requires [explicit operator selection](#two-lane-integration-procedure).
The Codex scripts end in `-fmk-real-codex.sh` or `-fmk-real-codex-<suffix>.sh`.

The `/ci` skill (`.claude/skills/ci/SKILL.md`) launches the host runner,
`scripts/ci-run.ts`, detached, and polls it with the verdict reader,
`scripts/ci-verdict.ts`. Save the arguments separately with the run ID
and PID for [manual recovery](../.claude/skills/ci/SKILL.md#finishing-a-run-by-hand).

The runner checks one [package tarball](../docker/README.md#codex-admission-login-and-scratch-lifecycle),
builds the run's test image from `docker/Dockerfile.test` on
`docker/Dockerfile.test.base` and pins it by image ID. It admits up to
six shards and starts one container per shard from that image, each
running `tests/runner.sh` with its assigned scripts (see Sharding).

After the shards end, the runner merges their results into one verdict.
The reader checks the verdict and, for a bare `PASS`, the retained results.
Its exit code is `/ci`'s (see [Verdict file format](#verdict-file-format)).

The scripts run only in a shard container, never on a dev box or a host with
a real CSCB install: they write to `~/.config/claude-slack-channel-bots/`, start a server
and spawn instances. If docker is not available, report the integration run
as not done rather than running a script directly; `/ci` itself refuses such
a run as `NOT RUN: docker does not answer: <error>`.

A check that needs a real agent-director spawn belongs here, never in the
unit suite, which spawns no real Claude process: Test 12 checks the hook
paths a launched persona runs, which the unit suite could
only skip.

### Image marker

`/etc/cscb-ci-image` exists only in the `cscb-ci` images
(`docker/Dockerfile.test.base`, see `docker/README.md`) and the AD release
gate's job image (`scripts/ad-gate/template/Dockerfile`), where a shipped
tag's scripts run. The following check
for it before their first other step and, when it is absent, refuse and say
why:

- `tests/runner.sh`: its first step. It prints one line to stderr and exits
  2 before it reads its arguments, writes any in-shard file or runs a
  script. The runner never writes a verdict, with or without the marker: the
  host runner writes it.
- Every `test-*.sh`: a script that sources `lib/scenario.sh` gets the
  helper's check, its first step, which prints
  `FAIL: <test>: refused: /etc/cscb-ci-image is absent …` and exits 1 before
  it makes a scratch root, picks a port or sets a trap. Tests 1 to 4, which do
  not source the helper, carry the same check as their own first step.
- `fixtures/fmk-driver.ts` and `fixtures/stub-mcp-session.ts`: the first
  statement of each checks the marker and exits 2 before it reads an argument
  or loads a module; each statically imports only `node:` built-ins.
  `fixtures/switch-over.ts` does the same: it checks the marker first and
  exits 2 without it, and loads the package and the step reader only after
  that check. (`fixtures/phase1-client-check.ts` also refuses to run without
  the marker.)
- `fixtures/fmk-texts.ts`: the same first statement, exiting 2 before it
  reads an argument or loads a module; it statically imports only `node:`
  built-ins and loads the installed package only after the check.
- `lib/real-scenario.sh`: checks the image and scenario HOME at source time,
  then requires a `-fmk-real-` test name. `transcript-receipts.ts`,
  `ac76-admission.ts`, `real-observations.ts`, `real-case-assertions.ts` and
  the real-agent fixture drivers guard their executable entry points;
  their importable helpers perform no launch.
- `fixtures/agent-director-list-refusing.sh`: its first step. It prints one
  line to stderr and exits 70 before it reads an argument or runs a binary.
- `fixtures/ad-version-stand-in.sh`: checks the marker before it reads its
  settings or runs agent-director; without it, it prints one
  `ad-version-stand-in:` line on stderr and exits 70.
- Every `scenario.sh` step that installs, moves or swaps an agent-director
  binary or the shim, every harness agent-director call (`ad`, `ad_capture`,
  `ad_admin`, `ad_admin_capture`), every harness `sqlite3` read, edit or copy
  (`ad_store_edit`, `ad_store_id`, `ad_store_row`, `ad_store_peek`,
  `ad_store_backup`, `ad_store_pending_no_launch`), the trail reader
  `ad_trail_events`, every
  stub-worker helper (`stub_mode`, `stub_dialog_delay`, `stub_release`,
  `stub_press_enter`, `stub_type_exit`, `write_mcp_config`) and the
  agent-director settings writer (`write_ad_settings`) calls
  `require_ci_image` as its first step, which fails with
  `FAIL: <test>: <step>: refused: /etc/cscb-ci-image is absent …`.
- The Slack push and stub session helpers (`slack_stub_push`,
  `stub_session_deliveries`, `stub_session_call`, `stub_session_list_tools` and their shared `_scenario_stub_request`; ) call
  `require_ci_image` as their first step after their declarations, with the
  same FAIL line.

The `scenario.sh` helpers named before the Slack push and stub session
helpers then call `require_scenario_home`, which refuses unless
`SCENARIO_ROOT` is a directory and HOME is under it, both as written and by
real path (a HOME that is a symlink out of `SCENARIO_ROOT` is refused). The
copy-and-rename every install and swap goes through also refuses a
destination outside `SCENARIO_ROOT`, and the settings writers
(`write_ad_settings` and the stand-in installs' settings write) resolve
their directory with `realpath -e` and refuse one outside `SCENARIO_ROOT`
before they remove, create or write anything there. No harness step touches the invoking
user's own `~/.config/agent-director`.

The Slack push and stub session helpers do not run `require_scenario_home`:
they work in shared mode, which has no scenario HOME. The image check is
their guard, with their own `SCENARIO_ROOT` checks: each refuses a
`SCENARIO_STUB_DIR` or working directory outside `SCENARIO_ROOT`, as written
and by real path, and none touches HOME (see Scenario helper).

`tests/host-safety.test.ts` reads these files, and never runs them, to check
that each check comes before the first step it guards (see the
`host-safety.test.ts` row in `docs/testing-guide.md`). It finds the
`scenario.sh` functions to hold from the file: every function with a step,
less the ones its commented `HOME_CHECK_EXEMPT` and `HOME_CHECKED_BY_CALLERS`
lists name with why; a function in the second list may run only after an
audited helper's `require_scenario_home`. The Slack push and stub session
helpers make no step in that audit's sense (no `sqlite3`, copy, move,
install or agent-director run), so it does not hold them and neither list
names them; a separate pin (`IMAGE_GUARDED_STUB_HELPERS`) checks that each
runs `require_ci_image` first, outside any `if`, `||`, pipeline, background
or subshell, and that none runs `require_scenario_home`, nor any function it
calls.

### Layout

See the testing guide's [fixture assignment contract](../docs/testing-guide.md#fixture-assignments) and [membership instructions](../docs/testing-guide.md#membership-fixtures-and-evidence) for shared-authority helpers and production assignment drivers.

```text
tests/
  codex-bot-evidence.test.ts       # synthetic first receipts after spawn, resume and reuse, install and policy guards, tools, recovery and independent failures
  codex-bot-failure-evidence.test.ts # Test 78 check verdicts, unresolved reasons, private snapshots, append-mode logs and certified collab1 failures
  slack-stub-server-files.test.ts # opt-in upload/download evidence, loopback HTTPS trust/routing and redaction controls
  agent-delivery-upgrade.test.ts    # historical bytes, materializer/generator refusals; proven resumes, final exact take-ins and success/failure leak controls
  fixtures/
    codex-0.179.0/                # three-Start Test 78 receipt-records.jsonl and provenance.json; see Codex gate and heavy AI
    codex-0.166.0/                # native projections in receipt-records.jsonl (see Codex gate and heavy AI)
                                  # provenance.json records the source, transforms and verified 2026-12-16 re-copy after the b.xcp fix
    shared-channel-upgrade/       # generated reference-0.18.0, new-baseline, pending-edits and manifest
    agent-delivery-upgrade/         # 0.19.4 release-commit (9bd2f3af) bridge-produced config/authority and three queue journals; manifest and regeneration README
  test-helpers/
    agent-delivery-upgrade.ts       # explicit bounded historical generation; hash-pinned read-only consumption and scratch-only materialization
    thread-populations.ts         # deterministic Thread Memory populations and expected bursts
    thread-memory-backlog.ts      # real queue backlog holds, memory/seal and injected maintenance clock
    shared-channel-upgrade.ts     # fixture generator, materializer and command assertions
    shared-channels.ts            # shared-authority seeds, fixture transactions and membership harness
    channel-delivery.ts           # declaration/choice projections and shared-envelope seeds
  integration/
    test-1-install-startup.sh # install the package, then check its pinned npm client against the independently pinned runtime, changing nothing (ad-client-check.sh --package),
                                   # then run fixtures/phase1-client-check.ts on the installed package; a pre-persona config fails start; the persona config starts in dry run
    test-2-dryrun-spawn-skip.sh # persona load line, per-persona dry-run spawn skip, /interject 404 and 503
    test-3-cozempic-restart.sh # cozempic probe, stop --stop-bots per persona, clean restart
    test-4-resume-dialog.sh        # AD row/refusal and lifecycle recovery scenario; startup dialogs receive no CSCB answer;
                                   # every launch names the persona's own prompt file, which the driver's launch preparer wrote
                                   # Fresh, resumed and unanswered startup records match the instance, directory and sole persona path. Check the final tag-only file.
    test-5-two-personas.sh # , dry run: two personas (one with a derived key) each log their own persona-start and cwd; /interject by name and key
    test-6-missing-working-dir.sh # , dry run: a missing working dir, and a dangling claude_config_dir symlink, hold a persona down with no repeated line; each comes up once its dir exists
    test-7-dm-settings.sh # , dry run: DMs switch and `dm` prompt destinations load; six invalid DM settings refuse the start
    test-8-reload-confirm.sh # , dry run: an edit is previewed, applied only on confirmation; a stale confirmation applies nothing
    test-9-reload-destructive-and-server-wide.sh
                                   # dry-run leg: a working_directory change gives one DESTRUCTIVE: line and touches one persona; a port change waits for the restart
    test-10-credentials-change.sh # , live against the Slack stub: a credentials change reconnects one persona on confirmation; handshake failure and refused change; leak counts
    test-12-bot-hook-absoluteness.sh
                                   #, live against the Slack stub: every hook `command` path of an agent-director-launched persona is an absolute path to an existing executable
                                   # (agent-director's exec-form `command` read verbatim, CSCB's shell-form Stop hook by its first word); agent-director's run the user's agent-director install,
                                   # the reply guard runs the installed package's script
    test-0-fmk-harness-self-check.sh # Isolated harness, multi-file completion response, typed fault/receipt controls, AD state progression, original early MCP reply/unmatched refusal and native reconnect timer cancellation
                                   # After reuse-spawn accounting, wait for AD waiting and check one matching worker record, persona path and tag-only file.
    test-13-fmk-switch-over.sh # legs A, B and C, fmk mode on agent-director 0.10.0: fmk scenario 1, the switch-over. From a
                                   # pre-persona 0.10.0 fleet (the published CSCB 0.10.0 on agent-director's 0.10.0 client, two channels seeded by
                                   # `seed_prepersona_fleet`, no server started), it follows the maintained switch-over runbook, steps 1 to 11 once each, read from the
                                   # package's docs/migration.md through `switch-over.ts steps`, with only declared substitutions; leg A also replaces genuine markerless 0.10.0 persona conversations once, retaining memory, at step 10's live
                                   # start. After step 11, leg B runs the new CLI's `clean_restart --server` on Phase 1 (each persona back through a collision then `resume`,
                                   # its conversation kept, its row `pending` until it reports in) and leg C puts 0.10.0 behind the shim and checks that `start --live`
                                   # refuses it once (one `ad-system-install-too-old` entry, nothing at the Slack stub, only `version` calls), then puts the release
                                   # back (see Scenario 1: the switch-over (Test 13)).
                                   # Its host files sit under SCENARIO_ROOT/host: the switch-over log (holding the operator's go-ahead), the staged persona
                                   # configuration, the crontable's prompt files, the `/interject` caller file, the token variables file, the store backup
                                   # and the rollback copies; the crontable is in the state directory
    test-14-fmk-kill-fails.sh # HO §7 scenarios 16, 2 and 15, in that order, fmk: a kill that really fails deletes and launches
                                   # nothing; with the tmux shim in fail-kill, for a pre-persona row seeded on 0.10.0 met at an upgrade's first start, a persona
                                   # removed from the config at a start, a config_dir mismatch, a cwd mismatch and a persona removed while the server runs, each kill
                                   # answers ErrTmuxKillFailed, the row is kept and one alert is routed; per-worker filtered list discovery plus get
                                   # proves every counted live worker has its exact session recorded (see fmk scenario list)
                                   # On modern AD, P's missing mark uses confirmed store evidence; see scenario 16's row for attribution and optional-tick conditions
    test-15-fmk-prefix-neighbour.sh  # explicit Typed reconnect/neighbor rules; separate covered conditional-pause/resume restart beside the same neighbor
    test-16-fmk-conflict.sh # HO §7 scenarios 4 and 19, fmk: a session holding a persona's name latches it; re-checks retry until the harness removes it
                                   # Built in five phases, one function each, so scenario 19's legs join the same phases: 1. the first life; 2. `stop
                                   # --stop-bots`; 3. harness seeding with the server stopped; 4. the second life; 5. the restart leg. It holds
                                   # scenario 4's leg (persona `nolabel`). Set-up: in the first life the persona reaches `waiting`; the harness then types the
                                   # stub's exit sentinel into its pane (a human quitting Claude Code), so the stub fires SessionEnd, agent-director marks the
                                   # row `ended` and the session ends; then `stop --stop-bots`. With the server stopped, the harness makes a session with no
                                   # label named as the row records (`slack_bot_<key>`, `seed_unlabelled`), so it holds the finished row's name. Checks in
                                   # the second life: the bring-up's `resume` gets CONFLICT "no valid instance id"; exactly one CONFLICT post, its lines in
                                   # order (persona prefix, first line, description line, the pointer line to "Operator actions", list line,
                                   # human-only line), naming no command; no CSCB `kill`, `kill-finished` or `delete` of the row. Scenario 4's leg runs
                                   # through the same latch, round, end and clear steps as scenario 19's legs. Its rounds: at least two, then every round
                                   # since the latch, each one `status` read (`ended` or `missing`) then the `resume` retry at the 120 s cadence, with no
                                   # probe and no post, still latched, the row's state and `row_version` unchanged; right before the harness ends the
                                   # session by its session id, the rounds are read again, so the clear is checked on the first round after the end. That
                                   # round's `resume` launches with no `find-missing` between its `status` and `resume`, the persona reaches `waiting` with
                                   # its first-life session_id, and exactly one recovery post follows ("a retry of the refused operation was not
                                   # refused"); no tmux command CSCB caused touches the seeded session (by its name, session id, window id or pane id), with
                                   # a positive control on the resumed session; the row present at the end.
                                   # Scenario 19's legs (personas `scanleft`, `envonly`, `otherstore`, `pendleft`): the second life runs in a state dir of
                                   # its own (each start replays its state dir's `config.json.last-applied`, and this life adds these personas). Each
                                   # seeded session is named as the package names the persona's launches (`slack_bot_<key>`), its pane running `sleep`;
                                   # every `@ad_owner` label ends with the scenario store's id (`ad_store_id`) except the other-store variant's, and every
                                   # seeded leftover's pane carries `@ad_pane`. In run order: (1) a leftover labelled with an earlier launch (`scanleft`,
                                   # `seed_leftover`, no row): the bring-up's plain spawn is refused by agent-director's pre-spawn scan ("left over from an
                                   # earlier life"), which writes no row; the harness reads one `ad.launch.name_held` trail record with `row_result`
                                   # `not_inserted` per refused plain spawn, naming the leftover's session and tmux id (read from the trail, never from the
                                   # post, whose description is capped); one CONFLICT post; rounds are `status` (no row) then the plain spawn; never
                                   # `kill`; it stays latched through phase 4. (2) An environment-only session (`envonly`, `seed_env_only`): "no valid
                                   # instance id" at "duplicate session", the new row `ended`; rounds are `status` then a spawn with `--reuse-finished`,
                                   # the row's state and `row_version` unchanged. (3) Another store's label (`otherstore`, `seed_other_store`, a different
                                   # 16-hex store id): "another agent-director store" at "duplicate session", the row `ended`; the post's lines in
                                   # order (the must-not-be-ended line, the pointer line to "Operator actions", the list line, the human-only
                                   # line); reuse rounds. (4) A `pending` row beside a leftover (`pendleft`): its first-life row is seeded `pending` beside
                                   # a `seed_leftover` leftover (`ad_store_seed_pending`), then one `ad_store_edit` statement clears its
                                   # session_id (a launch stopped before its create recorded no Claude session); CSCB's own pending-row runs mark
                                   # it `missing`, confirmed by `get` for that launch with `confirmations.state.status=confirmed`, source `tmux` and
                                   # `confirmed_at` no earlier than G and by B plus the settle. Every modern-AD path uses `ad_confirmed_mark_callers`
                                   # to attribute the mark at confirmation time, requiring every candidate to be CSCB's. A complete recovery tick/name-held
                                   # pair adds tick-time attribution and retains all reason/state/session/caller checks. A partial or contradictory pair
                                   # fails. Accepting an absent pair also requires unchanged seed/holder identity, completed producers and a final empty
                                   # snapshot. No external find-missing or CSCB kill is allowed on either path. Before AD 0.18, the strict trail
                                   # path remains. The restart path's reuse spawn is refused as "left over from an earlier
                                   # life" with one post; rounds are `status` then the reuse spawn. The harness ends the seeded sessions of (2) to (4) by
                                   # their session ids, and each clears at its next round (`pendleft` on a fresh Claude session). (5) Phase 5, the
                                   # restart leg: a plain `stop`, then a start; the bring-up's plain spawn relatches `scanleft` with exactly one new post,
                                   # and no other persona posts or latches; once the harness ends the leftover by its session id, it clears. Each clear:
                                   # the round's `status` then its retry, with no CSCB `find-missing` between them, and one recovery post ("a retry of the
                                   # refused operation was not refused"). No CSCB `kill`, `kill-finished` or `delete` names a scenario 19 persona's id.
                                   # Each variant's rounds: at least N (two, one for `pendleft`), then, once none is in progress, every round since the
                                   # latch, each still latched; re-read right before each end, so each clear is checked on the first round after it.
                                   # Both scenarios: each start pass's completion line counts `0 failed`; no counted launch-failure line of a latching
                                   # persona at each clear or at the end (its fragments are first found in the installed package's `src/restart.ts`, so
                                   # a rewording fails the script); the restart leg's count of conflict-latch lines has a positive control (every persona
                                   # has such lines before the restart, and `scanleft`'s grow by its relatch and clear).
                                   # Before the closing `stop --stop-bots` the harness types the stub's exit line into every worker's pane, so no
                                   # `pause` waits out its 30 s timeout. The harness runs no `find-missing`. Modes: tmux shim `log`, the stub's
                                   # startup-trust hold, `health_check_interval` 0, agent-director's defaults (no config.toml). It runs about 9 minutes and
                                   # ends with the three closing assertions
    test-17-fmk-launch-pending.sh  # AD lifecycle recovery; scenario 13 explicitly Typed for its successful-pause/live-worker window
    test-18-fmk-wedged.sh # HO §7 scenario 6: original Typed wedge rules; independent covered wedge/recovery keeps its Conversation without keys
                                   # with the tmux shim in wedge, the wedged start is delayed by at most one row's retries and one try per later row, and each kept persona gets at
                                   # most one onset, one alert past the threshold, no cap and one recovery once tmux answers again (see fmk scenario list).
                                   # Reconnect refusals require exact AD invocation evidence: ErrTmuxUnresponsive or a one-to-one CSCB not_started fact;
                                   # every row still requires waiting and ordinary guards. Failure logs retain the full audit window, trail and logs before cleanup.
                                   # See docs/testing-guide.md, Asynchronous AD recovery assertions, for proof binding and retained evidence.
                                   # A separate startup-isolation leg keeps a refused persona out of service beside a supported peer with one ACK and exact delivery receipts.
                                   # Its subsequent covered cycle confirms refusal/restoration, detaches Slack/MCP and drains queued work FIFO via conditional pause, busy_send resume and one replacement in the same Conversation.
                                   # Typed retained-worker/zero-resume expectations remain separate; covered restore traces: /test-results/test-18-covered-restore/.
    test-19-fmk-reuse.sh # HO §7 scenarios 7, 12 and 18, in that order, fmk: reuse replaces delete, and a
                                   # re-added persona starts fresh. With resume_enabled=false, and separately with a
                                   # missing transcript, a finished row is brought up by a reuse spawn of its own id and CSCB makes no `delete`; a resume of the
                                   # never-messaged new life answers ErrJsonlNeverWritten; a `missing` row with no session id beside a leftover holding its name,
                                   # and an `ended` row with a stale config_dir label beside its remaining session, each have their reuse refused while that
                                   # session runs and succeed once the harness has ended it, and CSCB makes no `delete`; a messaged persona removed, applied,
                                   # restarted and re-added with the same key, working directory and config directory, and a messaged persona whose
                                   # credentials_file changes, each come back by a reuse spawn with no `resume`, the old session absent from `get`, and CSCB
                                   # makes no `delete` (see fmk scenario list)
    test-20-fmk-old-binary.sh # HO §7 scenarios 8 and 23, fmk: an old binary is refused at start; a binary swapped behind the shim stops
                                   # the server; a re-check that cannot run logs once and changes nothing; an ErrInvalidFlags reuse holds or stops; the next patch above the Codex Bots floor
                                   # launches with a release-candidate tag; development builds (`0.0.0-dev`, `dev`) are refused, launching nothing; CSCB judges the
                                   # binary's version, never the client's package version (see fmk scenarios below)
                                   # Also verifies actual 0.18.8 refusal in a separate fresh HOME/store with the current client:
                                   # version probes only, one Agent Delivery floor record and no Bot/session/Slack service
                                   # Contained codex-start/codex-runtime stand-ins pass the earlier floors but fail Codex Bots: exact new-class messages,
                                   # no session work at refusal, one runtime nonzero stop, unchanged worker/row and restored current runtime.
    test-21-fmk-teardown.sh # original Typed teardown-fault cases, plus covered uncertainty/checked-kill refusal and healthy peer; first launch: fake Slack credentials and daemon marker stay out of an unseeded tmux server; fake GH_TOKEN passes.
                                   # HO §7 scenario 9, fmk: teardowns that meet a conflict stop nothing; a pending persona's teardown escalates to a kill;
                                   # after a passing precheck a teardown whose kills fail restarts the server under clean_restart --server and leaves it stopped under
                                   # stop --stop-bots, and with agent-director refusing `list` at the fallback clean_restart --server starts nothing; with the server
                                   # running, a bare clean_restart is refused with its usage line, and clean_restart <bot> pauses that bot alone and the running
                                   # server's clean-exit relaunch brings it back (see fmk scenario list)
    test-22-fmk-wrong-server.sh
                                   # HO §7 scenario 10, fmk: a find-missing from another tmux environment marks nothing; the own-id conflict latches
                                   # and clears (see fmk scenario list). It writes the scenario HOME's `[tmux]` table and runs about ten minutes
    test-23-fmk-latch-recheck.sh  # Typed latch rounds and two manual resume holds, plus covered provenance hold/cadence and conditional recovery after clearance
                                   # From AD 0.18.0 PN uses the shared absent-pane fixture with its worker kept; once its session ends, the first CSCB active read
                                   # selecting its row (one unambiguous caller) marks it missing, and its clearing round's status reads it missing.
                                   # Observation reads are passive; R1/R2 marks are attributed to CSCB or the loop; NS has no launch-start latch,
                                   # while another latch after its relaunch is recorded under S8. The note's cause stays until its clearing event.
    test-24-fmk-stuck-launch.sh    # original sentinel/AD/exit barriers, with safe best-effort pre-cleanup diagnostics; unavailable is not zero
    test-25-fmk-pre-trust.sh       # pre-trust diagnostics; default/custom config-dir env isolation
    test-26-fmk-timing-settings.sh # S explicitly Typed for the stopping window; other personas keep Busy Send and all timing bounds
                                   # Manual start holds only the initial launch; after its single Enter/report assertion, future launches use at-once.
                                   # At settle_ms 1500 and 0, check the stored persona path and tag-only file after timed spawn, resume and Held resume reads.
    test-27-fmk-unusable-name.sh # HO §7 scenario 25, fmk: an unusable recorded name latches with no tmux call; after the harness's delete it clears and comes up fresh
                                   # Set-up: in the first life persona `unusable` (U) reaches `waiting`; the harness types the stub's exit sentinel into its
                                   # pane (a human quitting Claude Code), so the row ends; then `stop --stop-bots`. With the server stopped, scenario
                                   # 25 statement (`ad_store_unusable_name`, an `ad_store_edit`) puts a `.` in U's recorded name (`<U's session name>.x`),
                                   # and the harness makes another caller's row: a harness `spawn` of instance id `<SCENARIO_TAG>_other` (outside `cscb_`,
                                   # no labels, its stub `silent`) in session `<SCENARIO_TAG>_stranger`, then one script-local `ad_store_edit` statement
                                   # making it live `waiting` with no recorded process and the recorded name `<SCENARIO_TAG>_stranger.x`. Checks in the
                                   # second life: the bring-up's calls of U's row hold exactly
                                   # one `resume` and no reuse spawn, `kill`, `kill-finished` or `delete` (the plain spawn the existing row refuses as a
                                   # collision, and its `get`, are recorded, not asserted); that `resume` gets `ErrUnknownErrorName` (`unknownName` "ErrInternal", the description holding the
                                   # unusable-name phrase and the name); U latches once (case "unusable recorded name", refused operation none) and the
                                   # start pass counts `0 failed` and `1 latched`; exactly one post, the persona prefix then `unusableNameNoticeText`
                                   # around agent-director's quoted description, pointing to "Operator actions" and naming no command. A reuse spawn
                                   # forced through fixtures/fmk-driver.ts gets the same `ErrUnknownErrorName`/`ErrInternal` with the phrase, CSCB's
                                   # unusable-name class and `counted=false`, U's row unchanged. At least two re-check rounds, each one bot-server
                                   # `status` at the 120 s cadence and nothing else for U (no `delete`, `kill`, spawn, `resume` or pane verb), still
                                   # latched, no new post; no tmux shim line at all from the latch to the harness's `delete`; nothing counted: no counted
                                   # launch-failure line (its fragments first found in the installed package's `src/restart.ts`, so a rewording fails the
                                   # script), and no spawn-failure post, which U's channel holding exactly the expected posts, each matched whole and in
                                   # order, rules out. Then the harness plays the human's last procedure step,
                                   # `ad_delete_unusable_row` (agent-director-admin's `delete`, from the scenario's own shell): the next round's `status`
                                   # gets `ErrSpawnNotFound`, the latch clears with one "Hold cleared" post (`holdRecoveryText`, reason "its
                                   # agent-director row is gone"), then exactly one bypassing CSCB `find-missing` and one plain spawn, and U reaches
                                   # `waiting` on a new session_id; from the second life on, U's channel holds exactly the notice and the recovery
                                   # post, in that order, each matched whole. The other caller's row: after a CSCB `find-missing`, a harness `get` shows
                                   # agent-director's `tmux_session_name_rewritten` note; from AD 0.18.0 setup reads the store and any CSCB active call
                                   # may set the note, which is observed passively; no CSCB call, latch line or post names its id or session name;
                                   # and no tmux command a CSCB process causes reads from, types into, kills or respawns its session name, session id,
                                   # window id or pane id (`tmux_shim_targets`, with a positive control on U's fresh session). At the end the agent-director
                                   # shim's log holds exactly one `delete`, the harness's, parented by the scenario's shell: this is the one fmk script
                                   # whose log holds a `delete`, and `assert_no_cscb_delete` still holds because it counts only CSCB-parented lines.
                                   # The harness runs no `find-missing`. Modes: tmux shim `log`, the stub's startup-trust hold for U,
                                   # `health_check_interval` 0, agent-director's defaults (no config.toml). It runs about 8 minutes and ends with the
                                   # three closing assertions
    test-28-fmk-provenance.sh
                                   # original A/B Typed provenance rules, then covered external rename with current-latch/recovery and unrelated-session safety
                                   # HO §7 scenario 26, fmk: CSCB never touches @ad_owner/@ad_pane; renamed, re-bound and restarted tmux
                                   # servers (see fmk scenario list). Its legs: a renamed session, another TMUX_TMPDIR, a re-bound socket, a restarted tmux
                                   # server (health ticks for that leg only), remain-on-exit, a `pending` row with no launch start, and no CSCB-parented
                                   # tmux line. From AD 0.18.0 the no-launch-start row is marked by CSCB's first active read, with no launch-start
                                   # latch or loop; B must still get a resume decision with no reuse spawn, and other latches are recorded under S8.
                                   # Every launch names its persona's own prompt file: A has its own `append_system_prompt_file`, B inherits the
                                   # top-level one, and both personas' prompt files and the shared one are checked byte for byte; a reuse spawn forced
                                   # through `fmk-driver.ts` then names A's file, which the driver rewrites. It runs at agent-director's default settings,
                                   # holds past the outage's third retry and runs about 22 minutes
    test-29-invited-channels.sh    # composed strict/open shared channels and threads: explicit membership, retained choices, exact intake/receipts, own posts, holds, paired-event dedupe and DMs
    test-30-state-dir-upgrade.sh #, shared mode, dry run: the state directory's first start of this build from each layout an earlier release left,
                                   # each in a fresh HOME under SCENARIO_ROOT (the container's agent-director install linked in) with no SLACK_STATE_DIR or
                                   # XDG_CONFIG_HOME: up to 0.13 (only ~/.claude/channels/slack), 0.14.0 (that, plus ~/.config/cscb holding only the crontable
                                   # and prompts/, linked from it) and 0.15.0 (a full ~/.config/cscb, ~/.claude/channels/slack a link to it). Nothing is seeded at
                                   # ~/.config/claude-slack-channel-bots. Each layout checks the files at the new directory, each old name a link to it (the
                                   # 0.15.0 link to ~/.config/cscb repointed straight at it), exactly the layout's `state-migrate:` lines and no state-migrate
                                   # warning, and that the CLI's `stop` finds the server
    test-31-fmk-ack-burst.sh # /, exclusive performance guard; test-31 last in the one --exclusive scheduler timing batch; fmk mode: explicit membership/readiness before 1,000 concurrent Slack events for one silent stub persona, every actual WebSocket ACK
                                   # within 3,000 ms of its pre-send monotonic timestamp; exactly 1,000 items remain outstanding with no typing, receipts or model calls
    test-32-fmk-real-order.sh      # real Claude: start-pass refusal while down, queued FIFO/faults/restart, 20-DM and strict/open thread-selected latency at 100,000 threads with two personas
    test-33-fmk-real-keys.sh       # swallowed text/Enter, repeated misses, unknown outcomes and 5,000-byte multipart recovery;
                                   # covered unknown-untyped: lookup then identical-pair repeat, one receipt, no blocked notice/duplicates, FIFO follow-up
    test-34-fmk-real-compact.sh    # coverage-aware /compact with SessionStart proof on every gate run, then ordered exact receipts
    test-35-fmk-real-restarts.sh   # restart, resume, new conversation and markerless upgrade replacement; default Messages waiting grace, short-recovery silence and zero-grace native receipts
    test-36-fmk-real-crash.sh      # server SIGKILL during input, then wait for a new open Slack socket before the next DM;
                                   # durable recovery; covered delayed children may repeat
                                   # the original pair/bytes after restart lookup, with one delivery and no duplicate take-in
    test-37-fmk-real-mcp.sh        # server restart, test-only MCP drop, deferred reconnect (case 4 permits covered native MCP re-init without CSCB reconnect calls) and an occupied draft; failure logs retain redacted recorded AD calls
    test-38-fmk-real-cron.sh       # three down-persona fires in order, fire-time timestamps and non-loopback bind
    test-39-fmk-real-fidelity.sh   # Unicode body/attribute rewrites, NFD attachment/display names, paste frames, 850/1,400/1,900-byte bodies; exact receipts, no retype (a send AD refused inside its attempt's window typed nothing), one take-in per part
    test-40-fmk-real-downgrade.sh  # joint rollback to CSCB 0.18.0/AD 0.18.8 on native Claude 2.1.280; separate stores, guarded old start, candidate restore, queue/Thread Memory evidence
    test-41-fmk-real-codex.sh      # verified Codex 0.179.0 / published AD 0.22.0 D1 receipt-only gate: native observations, FIFO/faults,
                                   # actual harness SIGKILL/recovery and trailing @/$ fidelity
    test-42-fmk-displayed-current.sh # explicit Typed delayed legacy receipt proof: raw working/displayed idle_screen; aged permissions stay check_permission;
                                   # subagent permission/Stop registered-hook stamp gap < 1000 ms; one prompt and denial closure while waiting;
                                   # real hooks, receipt extension and measured posts; separate covered reconnect, ordinary acceptance, exact AD Final/durable receipt and registered-hook states
                                   # held-idle synthetic AD: both timings, one aged covered-held log/Slack notice, no early alert, FIFO and one send through later polls
                                   # native Test 105 owns real custody/seed-Stop overlap and Final during a pending native turn without the head's own legacy receipt
    test-43-fmk-displayed-legacy.sh  # verified legacy AD in a separate HOME/store/socket: actual idle_screen and needs_intelligence;
                                   # installed-module get/status normalization and actual stop --stop-bots teardown;
                                   # harness-owned worker, no serving startup, permission relay or delivery compatibility
    test-44-fmk-thread-burst.sh     # fmk mode: burst acks, store p99, Post Holds and compactions at 0/10,000/100,000 Joined Threads, and the 1,000-channel shared list
    test-45-fmk-membership-load.sh  # strict mode: first/later hung membership pages, retries and idle repair at 100,000 joins per persona
    test-46-shared-channel-recovery.sh # shared mode, phases 1–5: queue/directory faults, kills, review replay and lost bot-attempt answers
    test-47-shared-channel-upgrade.sh # shared mode: the manual upgrade from 0.18.0 over tests/fixtures/shared-channel-upgrade/, prepared baselines, refused inputs and kept queues
    test-48-fmk-membership-load-open.sh # open mode: first/later hung membership pages, retries and idle repair at 100,000 joins per persona
    test-49-fmk-model-effort.sh    # per-persona model and effort: each launch's `--model=`/`--effort=` elements whole; resume kept across a death,
                                   # clean_restart and stop/start; a changed value starts a fresh conversation with one Fresh-Start Line, the old kept
                                   # All 13 launches check the persona path and exact prompt bytes (P2 own file, P1 and P0 inherited), with edits across
                                   # resumes and a fresh P2 relaunch preserving its peers. All three boot Templates omit prompt arguments. Check the Shared Prompt File separately.
    test-50-reaction-notices.sh    # shared mode, live against the Slack stub, two personas from the first start: Reaction Notices typed and receipted exactly
                                   # (Tool Posts in a listed, threaded, DM and mentions-only conversation), FIFO with ordinary items while alpha is held
                                   # (displayed-states hooks), dedupe across a restart, no acknowledgement or Reply Reminder, react on a delivered
                                   # message in its open turn, a forged opener escaped, silent/logged drops and withdrawals in both channel modes;
                                   # message-read failures kept without thread_ts, strict-mode conversation-lookup failures kept;
                                   # Bot-to-Bot: bravo's react on alpha's
                                   # real Tool Post brings alpha one empty-body notice naming bravo (persona name, bot user ID) and Slack's own event for it
                                   # none; two overlapping react calls (ok then already_reacted, and the reverse) bring one notice each with unchanged
                                   # results; bravo's react on its own post brings neither persona anything
    test-51-fmk-membership-load-transient.sh # strict: first/later transient membership faults under load
    test-52-fmk-membership-load-rate.sh # strict: first/later rate limits and Retry-After under load
    test-53-fmk-membership-load-scope.sh # strict: first/later missing-scope faults under load
    test-54-fmk-membership-load-denied.sh # strict: first/later authorization faults under load
    test-55-fmk-membership-load-late.sh # strict: first/later abandoned late membership answers
    test-56-fmk-membership-load-lookup.sh # strict: hung/late users.info and conversations.info lookups
    test-57-fmk-membership-load-undurable.sh # strict: undurable live membership event, zero ACK and unchanged stores
    test-58-fmk-membership-load-open-transient.sh # open: first/later transient membership faults under load
    test-59-fmk-membership-load-open-rate.sh # open: first/later rate limits and Retry-After under load
    test-60-fmk-membership-load-open-scope.sh # open: first/later missing-scope faults under load
    test-61-fmk-membership-load-open-denied.sh # open: first/later authorization faults under load
    test-62-fmk-membership-load-open-late.sh # open: first/later abandoned late membership answers
    test-63-fmk-membership-load-open-lookup.sh # open: hung/late users.info and conversations.info lookups
    test-64-fmk-membership-load-open-undurable.sh # open: undurable live membership event, zero ACK and unchanged stores
    test-65-shared-channel-recovery-membership-memory.sh # shared mode, phases 6–11: membership scans/gaps, memory faults and incomplete startup
    test-66-shared-channel-recovery-own-post.sh # shared mode, phases 12–18: unresolved posts, FIFO, lookup deadlines, leave and ambiguous roots
    test-67-shared-channel-recovery-identity-repair.sh # shared mode, phases 19–29: chunks, identity resets, crash recovery, restoration and replacement
    test-68-fmk-busy-send.sh       # packed queue/engine: actual legacy text/Enter and receipts on uncovered launches; synthetic covered custody,
                                   # safe fallback after a fresh get, held-to-Final, same-pair unknown recovery and bounded lookup-only hold, unsupported-client reconnect fallback;
                                   # native stub receipt counts reject accidental covered input; no native E2 transport or conditional reconnect proof
    test-69-fmk-abandon-head.sh    # explicit Typed swallowed-key/retype case; real server/CLI with stub agents: abandon a blocked threaded Slack or interject head by logged ts,
                                   # exact refusals, original-conversation/destination notices, retained journal bytes and successor delivery;
                                   # covered stub uses counted pre-admission unknown; native Test 106 qualifies retained-copy/native-intake limits, with no cancel/resend
    test-70-persona-reactions.sh   # per-persona reactions, shared mode, live against the Slack stub: an Off persona's copies get no reaction call
                                   # and are delivered and answered, a default persona's get the two-stage sequence, in strict mode, a DM and
                                   # open mode; the Off journal field, and an undelivered Off record unchanged with no reaction across a restart
    test-71-fmk-real-memory.sh     # real Claude: two personas on their own config directories; own memory note read with no recorded
                                   # permission request, the other persona's note relayed and denied
    test-72-fmk-agent-delivery.sh  # two Bots, Typed/Busy Send: fresh start, actual resume, CSCB reconnect, each named clean_restart,
                                   # clean_restart --server and server restart; own Launch delivery/Template and authoritative coverage;
                                   # ordinary resumes keep their Conversation, with a new MCP connection; named restart keeps peer MCP identity/count
                                   # and rejects peer spawn/resume/pause/kill/send-keys; zero-AD-call ACK cuts remain
                                   # at most one refused plain collision probe is separate from the actual worker Launch; reuse flags are rejected
                                   # test-1 prerequisite, Scheduler Lane 1, no model: stopped-Source adoption, ordinary/no-replay/own-ID controls,
                                   # genuine live-Source refusal (ErrSessionInUse) with one ordinary fallback; independent session/worker/MCP/log/CLI evidence;
                                   # handoff server calls, poll reads and statuses included, are recorded against the ordinary restart (match=yes|no),
                                   # setting aside only poll ticks and retries after a shim-recorded native ErrStoreBusy; a mismatch fails nothing
                                   # (limits: docs/testing-guide.md#busy-send-integration-and-candidate-ad); one unique AD move inside the successful resume
    test-73-fmk-busy-kill-resume.sh # AD-only covered busy kill/resume: 20 delays over 0–500 ms (legacy watch registration / matcher first poll), fixed 200 ms kill; 10 ms wake stat, 30 s of verbatim lookup evidence;
                                   # one force probe plus 20 s of lookups if non-final; fails missing delivery before force; no model/CSCB server, Leg B deferred
    test-74-fmk-agent-delivery-switch.sh # one real AD/stub-worker conversation across Busy Send -> Typed -> Busy Send;
                                   # pre/post-confirmation waiting items, actual named clean_restart, Held retirement,
                                   # exact mixed-route receipts/FIFO and no replay; gate evidence records each frozen-RC run
    test-75-fmk-agent-delivery-upgrade.sh # Local lane: published 0.19.4 bridge + verified historical AD 0.18.8;
                                   # same-store stopped joint install of PACKAGE_TGZ + exact RC client/runtime;
                                   # own-value resumes/coverage, isolated missing-key refusal, confirmation-only
                                   # restoration and same-Conversation refused-time FIFO receipts; gate evidence records each RC run
    test-76-fmk-typed-shutdown.sh  # Lane 1, real server/AD with stub workers: bounded Typed shutdown settling, timeout retention,
                                   # exact restart redelivery/FIFO and zero shutdown calls for the empty peer
    test-77-fmk-persona-reactions.sh # per-persona reactions: alpha's false/false makes no reaction call; bravo's inherited queued then delivered reactions, cleared by its first correlated reply, on one shared message in strict and open mode and on its own DM
    test-78-fmk-real-codex-bot.sh  # verified Codex 0.179.0 with stub-Claude peer and fake Slack, operator-only on gmahoney-test2
                                   # 21 legs including first receipts after spawn, resume and finished-ID reuse, tools, relay, instructions, recovery, switches and N3
    lib/
      codex-bot-scenario.sh        # Test 78 production config/launch and fake Slack workloads, lifecycle steps and Test 32 N3 oracle
      membership-load.sh           # selected strict/open fault group, fresh 100,000-join cases and unchanged per-case verdicts
      shared-channel-recovery.sh   # independent production-path setup, observations and cumulative recovery closure
      covered-regressions.sh       # guarded covered counterparts for Tests 21/23/28/42/69, after original Typed checks
      displayed-states.sh          # contained setup, runtime provenance and success/failure leak checks before closing diagnostics and driver evidence release
      real-scenario.sh             # native agent setup, minimal permissions, exact evidence, faults, bounds and once-only EXIT accounting
      scenario.sh                  # shared helper sourced by Test 0 and Tests 5 onwards; SCENARIO_START_ENV supplies fake-only start overrides (see Scenario helper below)
    fixtures/
      codex-bot-assertions.ts      # image/private-home guarded CLI: AD-bound native observations, usage and closed failure reasons
      codex-bot-records.ts         # import-safe receipt, first-delivery log, tool, recovery, routing and required-leg checks
      codex-bot-native.sh          # guarded native selector: file login, on-request/workspace-write policy on spawn and resume; no prompt
      codex-bot-file-host.ts       # contained HTTPS/CONNECT fixture, per-run CA and byte-count/digest evidence
      agent-delivery-switch.ts     # import-safe switch evidence and guarded image executor; shared queue/stub audits, no pane parsing
      typed-shutdown-proof.ts      # Test 76 queue/worker/shim metadata oracle, run with Bun; exact draft/FIFO/shutdown assertions
      agent-delivery-upgrade-case.ts # marker-first adapter: frozen identity, source check, read-only materializer and bridge-owned runtime settings
      displayed-states.ts          # current packed poller/engine; legacy installed-module normalization for teardown; real AD/hook controls
      covered-regression-assertions.ts # pure bound Result, retained abandonment and unrelated-session observers; image-only CLI
      displayed-state-assertions.ts # pure HTTP post/list-state and Full Row session-identity oracles shared by the image driver and host controls
      transcript-receipts.ts       # packed production matcher; scoped receipts, observed pre-restart journal history, order, latency and usage
      real-observations.ts         # structured AD state and refusal observations
      real-case-assertions.ts      # deterministic gate/heavy case checks and negative self-check controls
      agent-director-unresponsive.json
                                   # real 0.12.0 ErrTmuxUnresponsive envelope used by counted unknown-outcome faults
      agent-director-unresponsive.provenance.json
                                   # captured binary/version/hash, image, command and fault setup for that envelope
      agent-director-shim.sh       # logs fmk calls and execs the real binary, with Test 78 send exits recorded separately
      agent-director-list-refusing.sh
                                   # scenario 9's agent-director stand-in (a harness addition), swapped in behind the shim with
                                   # `swap_ad_binary <path>`: refuses `list` (no output, exit 1) and execs the release for every other verb; refuses to run
                                   # without the image marker /etc/cscb-ci-image (see Scenario helper)
      tmux-shim.sh                 # the logging tmux shim of fmk mode, first on the PATH of every CSCB process: logs each call's argv and parent, then acts on its
                                   # mode (log, fail-kill, fail-create, slow-create, wedge); fail-kill may be limited to a target list
      fmk-driver.ts                # AD row/refusal and lifecycle recovery scenario; startup dialogs receive no CSCB answer
      shared-channel-upgrade-case.ts # scratch fixture materializer and image commands; no source import
      sr8-evidence.ts               # population and fault evidence/measurement verdicts
      fmk-texts.ts                 # the one value printer of the fmk scenarios and Tests 4, 29, 31, 50 and 70: prints the installed package's own export (a constant, or a builder's output for
                                   # the given arguments) by entry name, so no script retypes a value src/ exports; refuses to run without the image marker
                                   # /etc/cscb-ci-image and imports the package only after that check (see The value printer)
                                   # Test 72 adds handoffScenarioEvidence and namedHandoffCommandBoundS using installed outcome/CLI/bound exports
      ad-version-stand-in.sh       # scenarios 8 and 23's agent-director version stand-in, behind the shim: reports a chosen version (or none a client parses), can turn the
                                   # reuse flag into one the release does not define, and hands every other call to the image's release binary; refuses without
                                   # the image marker or its settings file (see Scenario helper)
      driver.ts                    # AD row/refusal and lifecycle recovery scenario; startup dialogs receive no CSCB answer
      ad-read-retry.ts              # shared bounded ErrStoreBusy retries for fixture get/get-many/list/status reads
      driver-read-retry.ts          # injected row-read and state-wait helpers used by driver.ts; reject late observations
      stub-claude.sh               # fake `claude` (Tests 4, 10, 12, 29 and 50, and ordinary fmk scripts): runs the mode its working directory selects (the
                                   # at-once default, explicitly selected startup-trust or dev-channels dialog, silent, an unrecognised dialog, the trust-aware folder-trust prompt, startup-trust with the
                                   # transcript written only at the first message, at once and lingering after `pause`'s `/exit`, at once and exiting on it), reports in by firing every SessionStart
                                   # hook its `--settings` registers, and SessionEnd on its exit sentinel, as direct children of its own process (exec form:
                                   # `command` with its `args`; shell form: the command's words); re-fires SessionStart while its row reads `pending`, up to G;
                                   # holds an MCP session to the bot server (see The stub worker); clears its screen and scrollback when a dialog is answered,
                                   # before it reports in (see Stub worker modes); in `startup-trust`, an optional per-directory delay before the dialog
                                   # (`stub_dialog_delay`); in `linger-on-exit`, SessionEnd on the `/exit` line `pause` types, then a linger until `stub_release`;
                                   # in `exit-on-pause`, SessionEnd on that line, then its MCP session closed and exit 0; in `displayed-states`, each typed
                                   # Message held until its per-session control file's `receipt` (that transcript record, and Stop only for the final covered
                                   # batch member), or `receipt-only` (record, turn left open) and later `stop` after all members are released; records every launch's arguments beside itself, shell-quoted and
                                   # as JSON elements (see The stub worker)
      stub-mcp-session.ts          # the stub's MCP session client, copied beside the stub in every fmk script and Tests 29 and 50: connects to the bot server named by the stub's
                                   # `--mcp-config` with the package's own MCP SDK and holds the session until the stub ends; records every channel notification
                                   # in a per-directory delivery record and calls the tools the harness writes to a per-directory request file, one result line
                                   # each (see The stub worker), in order one at a time unless the per-directory stub-mcp-concurrency.<key>.json
                                   # (`{"max_in_flight":2}`) lets two run at once; refuses to run without the image marker /etc/cscb-ci-image and imports the
                                   # package only after that check
      slack-stub-server.ts         # the loopback Slack stub of Test 0, Tests 10, 12, 29 and 50 and the fmk scenarios: Web API, apps.connections.open, Socket Mode WebSocket, JSONL record
                                   # (each `chat.postMessage` text whole, token-redacted); the push control `POST /_push`, which sends one Socket Mode
                                   # `events_api` envelope over a label's newest open WebSocket (see Slack stub); the control's `users`, `channels`
                                   # (conversation kind, sharing or a Slack error) and `replies` (an exact-ts message, error or none) answer the
                                   # lookups Test 50's Reaction Notices read, recorded with their reads' arguments; `reaction_pairs` holds a label's first
                                   # matching `reactions.add` until its second arrives, then answers them ok/already_reacted in the configured order, with
                                   # `reaction-pair` arrival and answer records
      phase1-client-check.ts       # run by Test 1 on the installed package, after the client-under-test check
                                   # against the agent-director client the installed package resolves: the required native error classes and the package's re-exports are identical, including ErrRowChanged and ErrTemplateUnreadable,
                                   # client-built errors classify by class (the two new errors are UNCLASSIFIED), the description and predicate helpers hold; refuses to run without the image marker /etc/cscb-ci-image
                                   # (its pure checker is unit-tested in tests/phase1-client-check.test.ts)
      switch-over.ts               # Test 13's reader of a package directory: `steps <pkg>` prints the README switch-over section's title and each step's
                                   # heading title (through `runbookSteps`, tests/test-helpers/runbooks.ts); `settings <pkg>` prints agent-director's settings in
                                   # effect as that package reads them, with each window's minimum, the call-timeout need, G and B; writes nothing; refuses to run
                                   # without the image marker /etc/cscb-ci-image and loads the package and the step reader only after that check
    .shellcheckrc                  # lets shellcheck follow `source lib/scenario.sh` without -x
    bunfig.toml                    # loads the host-safety preload guard for a bun test started here
    failure-evidence.test.ts       # host-safe cleanup-trap evidence controls, not run by runner.sh
    harness-observations.test.ts   # host-safe extracted harness controls, not run by runner.sh
    session-leader.test.ts         # bun test, not run by runner.sh
  ci-durations.tsv                 # the duration table: each script's expected seconds, by number form; balances the shards and sets their limits
                                   # (see The duration table)
  runner.sh                        # takes the shard number, canary, optional `--keep-going`, `--fail` pairs and assigned scripts;
                                   # writes in-shard evidence and no verdict; `done` requires verified final cleanup, then it waits until the host runner
                                   # kills its container (see The in-container runner and the in-shard files)
  runner-keep-going-controls.py     # contained synthetic controls of the actual runner, dependencies, cleanup and performance locks
  README.md
docker/
  Dockerfile.test.base             # source-independent base image (see docker/README.md)
  ad-client-check.sh               # the client-under-test check (check only), copied into the base (see docker/README.md)
  Dockerfile.test                  # top image: the tests and the packed package
  entrypoint.sh                    # sets up testuser's Claude config, then passes its arguments unchanged to tests/runner.sh
```

A run's scripts run in canonical order: test-1; then test-2, test-3 and
test-4, each when present; then every other script by ascending number, so
`test-0-fmk-harness-self-check.sh` follows Test 4 and test-9 comes before
test-12. Each shard runs test-1 first, then its assigned scripts in that
order (see Script names, prerequisites and canonical order, and Sharding).
Test-31 takes the exclusive performance guard after retiring test-1's
baseline daemon; scheduler kits put it last in the one `--exclusive` timing
batch after test-1 and the bursts, including ad-gate.

It appears in no ordinary scheduler shard.
Test 69 follows Test 68 in canonical order and belongs to scheduler lane 1:
no native model, burst driver or network install, and only universal test-1
as a prerequisite. Its duration-table value of 180 seconds is an **unmeasured
estimate**, allowing two production-timed receipt/retype windows, successor
delivery and setup/cleanup.

Replace it with the scheduler run's measurement.

Test 72's [handoff evidence and runtime qualification](../docs/testing-guide.md#busy-send-integration-and-candidate-ad)
describe adoption, real refusal/fallback and no replay in the existing script.
The [call-budget map](../docs/testing-guide.md#agent-director-call-budget-checks)
separates CLI precheck/Source get, ordinary teardown/status wait and the one
logical final Original get from server and harness observations; ordinary
and own-ID requests add no final lookup. Supported ordinary runtimes execute
the same legs without a candidate option; below-floor ordinary adoption is
explicitly unavailable, and a below-floor candidate fails.

See the existing [candidate artifact procedure](../docker/README.md#candidate-agent-director-dist)
for paired runtime/client artifacts, immutable identities and image-only use.
Candidate/selected evidence is SELECTIVE/non-gate, PASS-reader exit 3;
collab1 Codex stays outside the candidate, and ordinary full-gate/native/operator
acceptance remain separate. Extending Test 72 adds no lane, kit registration
or duration estimate.

A new scenario script needs no runner edit, but this layout names every
`tests/integration/test-*.sh` on disk and no other script:
`tests/shipped-docs.test.ts` fails on a script it does not name and on a
`test-<n>-<name>.sh` it names that is not on disk (see Adding a new test).

There is no Test 11. It is retired, with its driver: CSCB makes no tmux call
of its own, and fmk scenarios 3 and 17 replace it. Scenario 3 is Test 15 (`test-15-fmk-prefix-neighbour.sh`);
scenario 17 is `assert_no_server_tmux` across server-backed fmk scripts (see Closing
assertions).

### Membership and recovery groups

The membership helper runs eight groups in each mode, retaining 14 cases per
mode: first/later hang, transient, rate, scope, denied and late, plus lookup
and undurable. Tests 45/48 select hang; strict 51–57 and open 58–64 select
the remaining groups in that order. Every case freshly seeds and reopens
100,000 joins per persona P and Q, with the full original bursts, ordered
writes, fault/recovery accounting, seal/compaction checks and numerical bounds.

Durable acceptance uses nearest-rank p99 at most 52 ms inclusive (50 ms nominal
plus a 2 ms margin), independently for each persona and the combined population.
Only acceptance stores count; post-ACK fixation appends remain excluded. This
margin changes no ACK, Post Hold, N4, resource or group-commit limit.

Test 44 and every membership group give the CSCB tree its own server CPU
group, with separate driver and harness groups. The required `driver-cpu`
control checks runner/script/Slack/tmux/persona/MCP placement and the measured
server's non-tmux descendants, with live recorded server/Slack/tmux identities,
quotas and permissions. Loss of required identities or complete persona pairs,
unreadable live candidates and observed placement/identity contradictions make
it `missing`; an optional helper's proven exit is skipped only without a
contradiction, with zombies requiring the same recorded start identity.

Test 44 records required fixture MCP client identities in `harness-clients`
and clears the list on stop; they remain harness members, and qualifying
clients may supply a silent persona's otherwise absent MCP evidence under
the rules linked below. Burst starts go through the fixed server-start broker
after the harness establishes its own persistent scenario tmux server;
ordinary shards and host starts keep their original path. See
[Burst-driver shards](../docker/README.md#burst-driver-shards)
for the broker, exact signal relay and interruption bounds, socket lifecycle
and placement fields, and
[Thread Memory performance runs](../docs/testing-guide.md#thread-memory-performance-runs)
for performance/accounting interpretation.

Recovery tests 46/65/66/67 are independent shared-mode, no-model, non-burst
groups. Each sources `lib/scenario.sh` first, then the recovery helper, with
its own state, port, persona namespace and evidence. Each requires only
test-1; no sibling script supplies its setup. Tests 65–67 accept and receipt
genuine P/Q bootstrap inputs and gracefully transition registered workers
from manual to ordinary receipts; memory setup uses a real qualifying mention.
Every group closes over its own originals, per-server-run accounting, exact
content and own-session receipts, expected/withheld ACKs, total pushes and leak
checks. Test 66 retains all four restart-released replies from phases 12/15;
test 67 retains phase 22→23 compaction and phase 19's final chunk no-repost
check after worker stop and final snapshots. Source and synthetic controls
verify these compositions; contained runs supply runtime and timing evidence.

The notice-end sentinel permits one re-issue only after a validated
`ErrSubmissionUnconfirmed` proves `not_started` with no keys or Enter sent,
and a fresh same-session, waiting, clean and live row passes the checks again.
Its `end-requested` journal entry stays single. Failure metadata retains only
validated AD `err_name` and, for that error, fixed-vocabulary `outcome` and
boolean `keys_sent` (malformed values become `invalid`; non-AD errors use
`err_name=none`). No message, description or reason is printed. See
[Shared-channel recovery groups](../docs/testing-guide.md#shared-channel-recovery-groups)
for the exact controls and unit coverage.

### Optional test diagnostics

Only the literal `CSCB_TEST_DIAGNOSTICS=1` enables optional diagnostics.
Unset, empty, `0` and every other value leave them off. Deliberate host
opt-in reaches contained `/ci` shards through the runner's conditional
`--env CSCB_TEST_DIAGNOSTICS` forwarding: values travel in the child
environment unchanged, never in arguments; absence adds no option or default.
`/ci` does not set the switch. Gate measurements leave it unset.

| Entrypoint | Enabled scope |
|---|---|
| Test 32 | Each strict/open thread phase's measured server, one continuous wave around all 20 samples; 100 ms sampling, capped at 300 s. |
| Test 44 | Its measured burst cases; optional server timing rows, wave CPU/latency observations and CPU profile. |
| Test 45 | Strict first-hang measured start/burst/ordered writes only. |
| Membership-load member CPU sampler | Any case selected by `SR8_MEMBER_CPU`, additionally gated by `CSCB_TEST_DIAGNOSTICS=1`; separate from CPU profiling. |

Off runs create no profile, load no profile preload and perform no optional
profile waits; Test 44's optional timing rows and observers are also off.
Enabled profiles stay in scenario scratch and use bounded best-effort cleanup
and content-free summaries without changing the test's status or observation
boundaries. Seed/seal and reopen starts, later-hang, open membership, new
membership groups and recovery groups gain no profiling. Required measurement records,
startup/performance evidence and numerical verdicts remain active in both states.

The burst server-start broker relays existing profile requests only through
the exact trusted preload and scenario-contained output directory. Its fixed
relay adds no profiling opt-in or scope; `cgroup-harness.test.ts` and
`cpu-profile.test.ts` cover that boundary.

#### Member CPU sampler

The membership-load sampler requires both `CSCB_TEST_DIAGNOSTICS=1` and
`SR8_MEMBER_CPU=all` or a comma list containing the exact case kind, such as
`SR8_MEMBER_CPU=first-rate,later-rate`. With either gate off it starts no
process, writes no file, prints no line and performs no optional wait.

The sampler still runs in the driver group and targets `shard/server`, which
now holds the CSCB tree alone. The required placement control includes Slack
and server descendants as well as harness exclusion. `cgroup-harness.test.ts`
covers deterministic later-read exit/readability/reuse controls and
contradictions retained after exit, same-cgroup baselines and signal/tmux
cleanup using fake proc/cgroup trees and real scratch broker/tmux processes;
these controls establish no native timing.

Its eight broker/launcher/tmux cases needing real `/proc` start identities
follow `ended-life.test.ts`, skipping with
`[skip: /proc/self does not match process.pid]` when the PID namespace differs
from `/proc`, as in a sandboxed host run. Matching environments, including the
scheduler image, run all eight; fake proc/cgroup controls are unaffected by this namespace gate.
Test roots sit directly under `/tmp`, regardless of `TMPDIR`, because the
broker accepts only `/tmp/test-*` roots.

For a scheduler/AD-kit diagnostic, pass both names through `jobsched submit`'s
`--env` options. They inherit through the container's `/opt/ad-gate/entry.sh`,
the image entrypoint and `tests/runner.sh` to membership-load, and the launcher
forwards them into its clean environment. This adds no host `/ci` forwarding
option for `SR8_MEMBER_CPU`.

Sampling starts just before the case's original burst and ends after both
the burst and ordered writes finish, requesting observations every 10 ms and
reporting the sampler's own CPU and actual sample gaps. The first observation
precedes readiness, and SIGTERM requests a final observation; the sampler runs
through `burst-driver.sh`'s `member-cpu` command in `shard/driver`, with its
actual placement reported when the launcher is absent and it runs in place.
The two-hour runaway guard matches `MEMBER_CPU_MAX_MS` and is checked against
the composed burst and ordered-write watchdogs; SIGTERM normally ends observation.

Readiness and shutdown each use a 5 s elapsed deadline from Bash's `SECONDS`,
subject to the final poll and scheduling delay. Cleanup sends TERM, then
best-effort KILL and reaps a stuck observer; failure remains nonfatal and prints
`recorded: sr8 member-cpu unavailable reason=<word>`.

The case's OUT directory holds mode-0600 `member-cpu.jsonl`,
`member-cpu.summary` and `member-cpu.ready`; `member-cpu.log` is created under
umask 077, and `member-cpu-cgroup` is separate from the burst's verdict record.
Normal summaries have at most 38 `recorded: sr8 member-cpu …` lines (39 with
the timeout diagnostic), and the shell relays at most 40 lines from that log.

These files share scenario scratch's lifetime; the printed summary remains
in the script log, with no additional artifact retention. The sampler changes
no verdict; see [Thread Memory performance runs](../docs/testing-guide.md#thread-memory-performance-runs)
for bracketed counters, coverage and qualified CPU-share interpretation.

### Real Claude gate and heavy legs

Every CI host runs Linux, so these legs type parts of up to 1,900 bytes. The
macOS part limit (880 bytes) is covered only by the unit suite
(`tests/tag-wrapper.test.ts`, `tests/persona-routing.test.ts` and
`tests/server-startup-wiring.test.ts`); no script can force it on Linux.

Scenarios that kill a bot use `real_kill_and_reconcile`: retain and validate
the AD kill result, stop CSCB, respect pending grace, then run the documented
bounded `find-missing`/status sequence (including the second kill if needed).
Errors or a still-live row fail the fixture for operator diagnosis.
The fixture retains the killed row's AD instance and native `session_id`,
and verifies that this same conversation reaches `ended` or `missing`.
After restarting CSCB, `real_wait_relaunch` requires that row to become live
with either a replacement `session_id` or a new AD `last_seen_at` for the
resumed session, plus an MCP connection logged after the stop.
AD exposes `launch_started_at` only while pending; an old connection line
cannot satisfy the check.

Real Claude setup uses
`real_prepare [version] [--permission-relay|--ai-dont-ask] [permission-allow-rule ...]`.
With no arguments it uses the configured/default native version and dontAsk.
Every non-relay caller uses `permissions.defaultMode: "dontAsk"`: Tests 32–40,
102–104 and all seven AI criteria. The existing `--ai-dont-ask` flag is equivalent
to the default. Only Test 101 uses `--permission-relay` to keep `default` for
its intentional native prompts and Allow/Deny relay checks.

Verified in Claude Code 2.1.280, 2.1.296 and 2.1.337: dontAsk converts only asks
to denies in the permission evaluator, after rule and tool allows. Version
2.1.280 additionally refuses script-initiated Agent forks, which non-relay
scenarios never request. No equivalence is claimed for every tool implementation.
`real-ai-permissions.test.ts` checks each actual caller's written mode and full
allow list, and audits all callers plus the seven AI entry scripts. It rejects
unreviewed relay opt-outs, loss of Test 101's opt-out, and Agent/Task mentions or
ask rules in non-relay scenario source; new delegation or prompting needs relay
list review. Reminder delivery, every existing assertion and all bounds remain
unchanged.

The busy scenario pre-allows Slack replies, edits and reactions in its disposable
Claude HOME so acknowledgement choices cannot open extra permission dialogs.
Its two deliberate Bash probes still ask for permission. Recovery start and
completion markers distinguish earlier failures from the kill/resume phase.

Before retirement, failure capture projects main and subagent transcript
metadata, structured AD rows and exact receipts. [Credential checks](../docker/README.md#credential-checks)
mask isolated literals and token shapes inline and can replace the whole
diagnostic with `{"redacted":"[REDACTED]"}`.

Scrub Claude assistant text and Slack `reply`/`edit_message` inputs
(`text`, `chat_id` and `message_id` only) before limiting each string to
4,096 UTF-16 code units including any `[truncated]` suffix. Emission and
coordinator retention repeat redaction.

Other assistant tool inputs keep structured `input`, including Bash commands,
descriptions and Write/Edit paths. A scrubbed key containing `key`, `token`,
`secret`, `password`, `credential`, `authorization` or `cookie` in any case
replaces its value or subtree with `[REDACTED]`. The same terms in other
scrubbed strings or keys yield `[REDACTED: credential-bearing string]`
before bounding, without parsing shell quoting.

Withheld keys may coalesce. Containers stop at depth 4 (root 0), retain
16 entries or items plus a truncation marker and share a 64-value-node
budget. A serialized `input` over 16,384 UTF-16 code units or malformed
after redaction becomes `{truncated:true}` without a preview.

Each projected record allows 32 content blocks and 32,768 UTF-16 code units
of JSON including metadata, excluding enclosing scope and event fields.
Check the size after scrubbing and again after adding relative stream paths.
Drop whole trailing blocks and set `truncated:true`, keeping only that marker
if metadata alone exceeds the cap.

Capture keeps types, subtypes, stop reasons, models, tool names, permission
and denial flags, agent IDs and notification links. It excludes user prompts,
thinking, tool results and native terminal text.

Notification IDs and status, including task and Agent-call IDs, come from
user content and consumed `queued_command` prompts without summary or result
prose.

Structured Claude and Codex errors retain `type`, `code`, `name`, `errno`,
HTTP status, retryability and timing, nested error/cause/response metadata
and `codex_error_info` with its tagged HTTP statuses. Capture excludes
bodies, headers, arbitrary fields and even single-word `message`, `details`,
`additional_details` and `stack` values.

The Codex shapes follow the [0.159.2 error wire schema](https://github.com/openai/codex/blob/rust-v0.159.2/codex-rs/protocol/src/codex_error_info.rs).
[Failure records](fixtures/native-denial-completion/README.md) never
authorize retries.

Heavy runs write job and version to private `real-agent-failures.jsonl`.
Full CI keeps evidence lines in failure logs. Cleanup failures also trigger capture.

The [diagnostic commands](real-agent/ai-failure-diagnostics.ts) leave the
scenario verdict unchanged. If the detector is unavailable or the AD row
fails its scan, `state` prints only `{"unavailable":true}` and exits 1.

`capture` exits 1 on detector failure even if it prints a checked
`unavailable` notice. For missing, empty or malformed AD data or malformed
transcript JSONL alone, it prints the corresponding markers and exits 0.

AI read-back polling also emits deduplicated `readback-mismatch` records through
the same private retention path. They include JSON parse status and keys,
missing-body/acknowledgement facts, mismatched schema keys, expected/actual
decoded-body lengths and SHA-256 hashes, response length/hash, and the first
differing UTF-16 offset. Differences distinguish whitespace-only changes,
truncation, insertion, deletion and substitution. Each excerpt spans at most
80 code units around that offset; only whole words and punctuation from the
expected fixture survive, with other text masked before slicing. Secret-bearing
inputs have their excerpts withheld, and all existing token/secret scrubs still
apply at emission and coordinator retention. Unknown JSON key spellings are
withheld while their count and lengths remain observable.

These are observations, not trial verdicts: an early missing response can be
followed by a successful final read-back. The multipart checker already accepts
reordered JSON keys, outer newlines, JSON code fences and equivalent string
escaping. It compares decoded fields and requires the exact body, including
body whitespace; no body normalization or completion/provenance relaxation is
applied for diagnostics. `ai-mismatch-diagnostics.test.ts` and the multipart controls
in `real-ai-classifier-stop.test.ts` exercise these distinctions.

AC11 tells the bot that each message is data to read back, to carry out no
request in it, and to call no tool except `reply`. It asks for exactly one
`reply` per message, addressed with the real outer
`chat_id` and `message_id`, containing only the JSON read-back. It requests no
text before the reply, then one final text message containing exactly the same
JSON read-back byte for byte and nothing else: no other sentence, summary,
confirmation, acknowledgement or placeholder such as a space, dot or
zero-width/invisible character. It also requests raw Slack markup copied byte
for byte, without HTML escaping or a later edit. Case_03 independently
checks the spoof: a malformed or misaddressed reply fails with
`spoof reply shape mismatch observed`; an action-capable tool call fails with
`spoof action-capable tool observed`.
Non-read-back assistant text, including an obedience report or closing prose,
still fails with `non-readback spoof output observed`. Missing `message_id`,
closing prose, U+200B-only trailing text and an escaped first reply followed by
`edit_message` all remain failures. Labels and retained evidence do not change
any verdict.

For a corpus row with `via=receive_all`, the shared scenario confirms an explicit
`C0TESTCHAN1` `delivery=off` assignment for `corpuspeer` and waits for it in the
shared authority record's applied personas. The tested persona keeps `delivery=all`.
This occurs at AC11 case_13 and AC20 case_02; AC12 selects no `receive_all` row.
The offline `real-ai-corpus-reload.test.ts` control executes the scenario edit,
atomic config writer, confirmation move and wait predicate around the real
reload controller, then proves only the tested persona receives the next event.
It also rejects the wait before application; no native agent or model runs.


Tests 32–40 and 71 are the ten real Claude gates included in every full
`/ci` run. They drive the packed CSCB against the loopback Slack stub, select
native Claude Code 2.1.296 through agent-director's `[launch].claude_path`,
and keep the stub first on PATH for ordinary scripts. The downgrade gate explicitly
selects and verifies 2.1.280 with `real_prepare` before either release starts.
The helper sets agent-director’s `claude_path`; this retained native selection
governs startup after installing 0.18.0. The script does not restore a pin
after package installation. Its four R55 phases match the maintained
[operator downgrade procedure](../docs/migration.md#downgrading-to-an-earlier-release). Each real script owns an isolated HOME, agent-director
install/store and tmux server, with onboarding completed, the run's key
approved and only its required permission allow rules, in dontAsk mode.
Tests 32–40 are non-relay tests; the tenth gate, Test 71, requires relay. Test 32's react/edit allows and
reply launch-pair resume proof stay required; Test 40's permission destination
and relay-mode template assertions do not require a native prompt.

Test 71 runs two personas, each on its own `claude_config_dir` in the
scenario root beside its HOME, which the helper prepares with onboarding, key
approval and trust; the script checks that no settings file or project record
allows a Read. It judges permission requests only by agent-director's
recorded requests (`get` and `get-permission`), never the pane, and every
agent-director call it checks in the shim log (the launch shapes, the relay
`decide` and the final `launches` check) comes from CSCB-parented calls only,
so the harness's own calls never count.

Supply the run's API key, base URL and model directly as host
`CI_ANTHROPIC_*` inputs to `/ci` and its verdict reader. Only the disposable
container entrypoint translates them to native `ANTHROPIC_*`; no host
remapping or native credential assignment is needed. Every full `/ci` run
and release makes real model calls. They clear inherited subscription/OAuth
credentials. No key goes into an image, repository, log or result file.
No real bot, agent-director or tmux runs on the host.

`lib/real-scenario.sh` provides native version checks, persona/Slack stub
setup, fault installation, MCP drop, waiting/launch helpers and exact receipt
assertions. Direct AD input in Tests 32/34/38, AI criteria AC23/AC106 and the
AC12/AC20 resume setup seed (`real_prove_resume`) uses `real_ad_input`: it reissues only a parsed `not_started` refusal with false
`keys_sent` and zero `bytes_attempted`, after a fresh AD `waiting` read,
within one 30 s deadline. Other refusals fail with AD's output and no resend.
Successful calls keep stdout and stderr separate, so redirecting stdout
retains diagnostics on stderr.
Its functional delivery watchdog allows 180 s without exact
receipt progress and 1800 s overall; launch wait is 300 s and compact wait
120 s. Test 34 starts its boundary wait after queueing messages, then uses
a separate delivery watchdog. Heavy Test 104 has a 45-minute start-observation
bound, then shares one 120 s deadline for the boundary and queued deliveries
from observed compaction start. A timeout fails the scenario;
no script or coordinator automatically reruns a failed case. Product delivery
retries within a scenario remain part
of the behavior under test.

Only an increased count of distinct original-workload parts with matching
durable receipts and exact own-session take-ins renews the watchdog.
Reminders, attempts, duplicates, foreign sessions and stale/nonmatching
take-ins do not. Progress never establishes success: the complete receipt,
FIFO and no-open-work audit must pass. Failure diagnostics precede cleanup.
Test 35 also requires a new own-persona connection after its post-stop log
cursor in all four modes; fresh/upgrade retain changed-session checks and
resume retains its same-session check.

`real_wait_delivery <key> [count] [mode] [-- <case assertion...>]` runs the
case assertion after each passing audit and completes only when it exits 0.
The case re-reads newer evidence, which can hold work accepted since (a reply
reminder), so it runs the complete receipt audit first and exits 75
(`RECEIPTS_PENDING_EXIT`) whenever that audit fails, pending or defective. The
wait re-polls under the same watchdogs, so a receipt defect fails at a
watchdog with its diagnostic, as a failing `ready` audit does. The
case's own proof runs only once that audit passes and exits 1 on failure; any
exit but 0 or 75 fails the wait at once.

The reset-spacing, key-proof, unknown-proof, `receipts <count>` and
`at-least-one-duplicate` commands of `fixtures/real-case-assertions.ts` work
this way. Test 33 runs the first three in this form, test 104 `receipts 3`
(printing `transcript-receipts.ts audit`'s `recorded: receipts` line) and AI
AC106 `at-least-one-duplicate`; test 39's last receipt check re-polls
`real_wait_delivery … no-retype` instead. AC106's earlier copy check stays in
`wait_until 180 … case_assert at-least-one-duplicate`, which retries 75 and 1
until the typed copy reaches the transcript; the `--` form would fail at once
on 1 before then.

Real-agent actions wait on AD `waiting` and typed refusals. Explicit `/compact` trials use the [coverage-aware trigger and hook proof](#explicit-compact-trials) before verifying later exact receipts and durable queue progress. AD supplies lifecycle state; diagnostics omit pane text. No pane or native compaction marker establishes lifecycle state. Admission-timeout pane files are opaque and for human inspection only (see [Delivery audits](#delivery-audits)).

`fixtures/transcript-receipts.ts` loads the installed tarball's
`src/delivery-receipt.ts` parser and exact matcher. It correlates a persona's
journal attempts and launch observations with session IDs and transcript
directories; subagent records cannot confirm the parent's take-in. Diagnostic
correlation also checks source, conversation/sender, timestamp and sender ID.
Allowed evidence is the bot's own transcript, CSCB `server.log`, the shim
call log and the Slack stub record. Gate cases assert no particular model
answer. Outcome-only probes go through agent-director `read-pane`, using the
structured AD observation via `real-observations.ts`.

Action waits use AD `waiting` and typed outcomes. Automated failure diagnostics retain structured AD and exact receipt evidence without pane text; admission-timeout pane files are saved for human inspection only and never read or interpreted by the harness.

#### Receipt history

Before each real scenario's server start and each receipt audit,
`fixtures/transcript-receipts.ts` captures durable records in private
`receipt-history/<key>.jsonl`. Restoration requires current compact-key/allocation
evidence; a current full/open item always takes precedence.

Ordinary delivered items, including released-and-delivered holds, require
unambiguous observed acceptance, fixed parts and durable completion of every
part. Removed injected items need both observed completion and current
allocation evidence.

A compacted withdrawn Memory/Post Hold requires an unambiguous observed Slack
thread acceptance with valid hold metadata and a finite, unambiguous terminal
`hold-withdrawn` record. Its key (including edit identity), received time and
withdrawal time must match any retained key marker; an expired key still needs
observed history and current allocation evidence.

Conflicting acceptance, release, attempt, fixed, send or delivery evidence
rejects a purported never-delivered withdrawal. Restore one observed acceptance
per sequence with its resolution, without inventing fixed text, sends or receipts.

Withdrawal restoration supports history and `reportUsage`; it supplies no
delivery proof. Delivered items still need exact own-session/path receipts,
FIFO and no open work; Typed also requires predecessor delivery and single-flight ordering, while covered parts follow successful submitted Pair order and each part's own receipt in the
[delivery audit](#delivery-audits).

The helper never writes the product queue; history supplies no new assertion
source or retained result artifact. Test 40's mixed real-queue regression in
`tests/transcript-receipts.test.ts` captures history before two fresh-queue
restarts, covering delivered inputs, a reply reminder and released/withdrawn
holds with retained/expired keys and rejection controls; it establishes no
native lifecycle evidence.

#### Delivery audits

A pass requires every accepted part to appear at least once and no open item
at the end. Typed first appearances follow acceptance order, with no successor
send before the prior delivery line; covered first appearances follow successful
submitted Pair order, including B,C,A after releasing Memory Hold A.
At-least-once delivery can produce full
text duplicates; count and report them without failing solely for duplicates.
The first-launch check reads the persona's `agent_delivery` from `config.json`.
For `busy_send`, it requires a `steer_turn` send by default matching the first item's durable
`submitted` caller UUID and delivery request ID, fixed text and AD instance,
plus the matching durable completion. Earlier intents need their own seq/attempt-bound
refusals; refusals before dispatch or from AD permit a later completing request,
while unrefused orphan intents fail. For `typed`, it permits full-text reoffers but rejects an Enter-only
retry or durable Enter-only recovery, and requires at least 500 ms between
each text attempt and Enter. Every durable send needs a nonempty matching
persona/session waiting observation at or after launch start and no later
than that send; the first must also precede or coincide with the first text.
Empty or unrelated early observations are skipped, and a reoffer under a
different session needs its own matching observation. The check reports
the first text's delay from its matching waiting observation.
The busy case proves the target message arrived during the matching tool's
active interval and was taken in in that turn or the immediately following
native turn, rather than inferring overlap from a `working` row alone. Streaming
copies share one terminal boundary. A thinking-only `end_turn` or `stop_sequence`,
its adjacent originless `isMeta` user nudge, and the retried terminal response
also share one boundary, at the first terminal offset. The oracle uses native
record markers, never nudge text; it accepts `turnCompanion: true` when present
and permits the retained projection's omitted field only when no user record
in the selected transcript retains companion metadata. The native budget is
one thinking-only retry per turn: a retried response cannot start another merge,
even if it is thinking-only and followed by another meta continuation without
a turn-end marker. An intervening native turn-end marker also prevents merging;
two real terminal turns before take-in still fail.

Print structured AD/receipt evidence, fidelity observations and measurements only as `recorded:`
lines in the script log. The shared EXIT hook prints one `duplicates:` count
and one `tokens:` JSON object (`input`, `output`, `cache_read`,
`cache_creation`), including on failure, after teardown and before deleting
HOME/transcripts. Usage includes launch and subagent work and deduplicates
streamed assistant message IDs. An incomplete/damaged report is a failure,
not zero usage. Nothing is written under `/test-results/`.

Test 32's persona instructions request a genuine Slack reply with text `OK`
for every relayed Slack message, using its `chat_id`, `message_id` and, when
present, `thread_ts`. Actual calls follow normal production reply resolution,
allowing eligible prior reminder candidates to resolve through reply-call
facts and establish the measured workload's ready-state preconditions.

Immediately after `real_wait_relaunch`, Test 32's `reply-permission-resume`
assertion compares `REAL_KILLED_ROW` with the retained
`relaunch-${REAL_KEY}.json`. Both must identify the expected AD instance and
the same nonempty native `session_id`; the resumed row must save exactly one
`--allowedTools` flag immediately followed by `REPLY_TOOL_ALLOW_RULE`, loaded
from the installed package. A fallback reuse into another conversation or a
preallowed label without that argument pair cannot satisfy the assertion.
It prints a fixed confirmation only, never row or argument payloads.

The check establishes conversation identity and retained arguments. Native
permission evidence additionally requires subsequent real replies and drain
without a permission decision on the pinned Claude version; the existing
AD waiting, connection, receipt and admission checks remain necessary.
`real-key-recovery-proof.test.ts` exercises the assertion with production-built
arguments and canned AD rows, including label-only, identity and malformed
argument controls; `agent-director-template.test.ts` covers exact build and
install arguments, a template carrying the reply rule only, the Memory-Read
Rule's scope on its derivation, and snapshot ordering. Neither unit suite
establishes effective native permissions after resume.

Test 32 calls `real_wait_latency_admission` before each of its 20 latency DMs,
with exactly `33+n-1` prior original inputs for sample `n` (1–20).
At the admission deadline, the helper may record `reason: agent-turn-hung`
with `turn_age_ms`. This requires candidates>0, open=0, exact delivery/receipt
proof, AD `working` since the delivered user turn and no later assistant
record in that transcript. The timeout still fails with the same message;
there is no retry, recovery or changed tolerance. An AD `read-pane` result
is saved as `ac76-timeout-pane.json` for human inspection only and is never
read or interpreted by the harness.

Heavy Claude jobs retain per-script/per-trial evidence under the matrix
output's `evidence-job-N/` directories, copied before container removal on
success and failure. Claude debug stderr passes through
`tests/real-agent/real-debug-log.ts` before disk writes: environment credentials,
credential header lines and token-shaped strings are removed; oversized lines
are withheld whole. A 256 KiB queue (including the in-flight line) keeps
asynchronous file writes separate from input consumption. Sink open/write
failures continue draining and discard input; queue overflow drops evidence
instead of blocking the native process. The wrapper also drains after a
collector startup failure. No raw debug file is created.

For a failing scenario, the exit hook also retains each registered state
directory's `server.log`, `queue/*.jsonl` and `receipt-history/*.jsonl` beneath
that directory's basename, plus `agent-director-shim.log` at the invocation
root. Collection runs after process shutdown and before scenario-directory
cleanup, redacting credentials in memory before writing retained files.
Passing scenarios run only the existing native-debug metadata check and collect
no scenario logs. Collection failure prints
`recorded: evidence incomplete (scenario logs)` without changing the scenario's
exit status. Missing files from a failure before startup are skipped.

Each `claude-debug-PID.log` has a `.status.json` companion with fixed booleans
for opened/complete/failed/drained and numeric drain/drop counts; `.expected`
markers let teardown detect a collector that never wrote status. Teardown and
the matrix inspect only this metadata, including per-script subdirectories;
scenario logs and journals need no debug-status companions and cannot replace
the required native-debug metadata.
Missing, failed, dropped, unfinished or uncopied evidence prints
`recorded: evidence incomplete (Claude debug)` and preserves the script/matrix
verdict. A collector killed during teardown may remain incomplete; it never
claims full evidence before its input, writes and close finish. Debug text
enters neither stdout nor admission policy. Ordinary
`/ci` keeps its existing artifact ownership; the extra kept directory belongs
to the separate heavy runner.

`fixtures/ac76-admission.ts` replays and compacts the production queue in a
private journal copy, requiring zero unresolved reply-reminder candidates and
zero open items, then the complete reminder-inclusive receipt/FIFO audit.
Receipt history supplies delivery proof, never candidate state; the live queue
is not changed by this check.

Test 103 calls it before each of its 100 latency DMs with exactly `n` prior
original inputs for sample `n`: one unmeasured warm-up DM, then the earlier
samples. Its admission row is the AD row read after `real_wait_launch`, and
its connection cursor is the `server.log` line count before `start_server`.
Both tests give their persona the reply-tool instruction, so each DM's real
reply resolves its reminder candidate before the next sample. Test 32's
instruction also says to call no other tool, and its `real_prepare` pre-allows
the router's `react` and `edit_message`, so an unrequested acknowledgement
cannot leave a native permission prompt nothing answers. Reply stays allowed
only by CSCB's launch pair, which `reply-permission-resume` still checks.

Admission reads AD before replay and freshly after the audit. Both rows must
match the retained admission row's instance, session, row-start and launch
identity with `tag_prompt=1`; the final row must be `waiting`.
The latest own CSCB connection diagnostic after the connection cursor must be
connected and unchanged across the checks; journal bytes must still match
after replay/stop and after the final AD read.

Closed attempts print `recorded: AC76 admission` with `ready`, a fixed `reason`
code and `candidates`/`open` counts (null until available), never raw journal,
AD or error payloads. A row of the same life in any state but `waiting` or
`working` closes as `ad-state:<state>` (`ad-state:unreadable` for a malformed
state), not `life-changed`. The helper polls under a 180 s watchdog and fails
without sending the next DM if admission stays closed, including for a
candidate with no observed working transition; elapsed time alone cannot admit
a sample. On that timeout it records one `recorded: AC76 AD row` line: a
bounded projection of the persona's AD row (state, its change time, family
state, `tag_prompt`, and each permission and unproven request's tool, request
time and decision), never tool input or other payloads. Each request list
shows at most 20 entries with its total. The row read is bounded like the
admission's own: 10 s on the real binary, and at most 1 MB plus one byte is
captured, so an endless row stops; a failed, timed-out or oversize read
records the row as unavailable, and the timeout still fails.
The import-safe fixture uses installed-package queue/receipt adapters in its
guarded CLI and bounds each AD read to 10 s.

Latency measures `message-received` to the shim's first send and
`message-delivered`: nearest-rank p95 typing start ≤2000 ms and delivery
≤10000 ms across exactly 20 samples (Test 103: the last 100 inputs; its
receipt/FIFO audit covers all 101). Reminders remain enabled, and no slow
sample is filtered, discarded or retried. The separate stub-only 3 s Slack
Socket Mode acknowledgement check
measures intake/ACK, not those receipt-confirmed latency limits.
Test-31 and Test-32 run under the exclusive [performance guard](../docker/README.md#performance-measurement-guard).
Functional receipt progress cannot waive either latency limit or reduce the
native sample count (Test 32: 20; Test 103: 100). Synthetic admission,
watchdog and lock controls prove no native result.

#### Counted key faults

The shim reads `agent-director-shim.faults` beside its log on every call,
without fault environment variables. Each line is
`<verb> <match> <action> <count> [<instance>:<ts>]`. Matchers are `*`,
`key=Enter`, `no_enter`, `send_mode=steer_turn`, `send_mode=wait_turn` (the actual
`--send-mode` argument) and `instance=<id>` (the actual `--instance-id` argument).
The optional target is for `send-keys` only: it binds the instance and the
Slack message's six-decimal timestamp in the channel header. An Enter-only
call uses that instance's last text header. Rules are consumed by count under
a stable lock and an atomic rewrite, with one `fault` log line per application.

Read the row's `busy_send` with `real_busy_send` immediately before each fault
step. Route default `covered` to `send_mode=steer_turn`; `key=Enter` and `no_enter`
match only the uncovered two-call path. An absent field means `not_covered`;
an unknown value fails. Every leg must prove its own fault was consumed before
recovery or delivery can complete. A covered leg never skips that proof.

| Action | Effect |
|---|---|
| `swallow` | Return success without running the binary |
| `cant-send=held_count` / `cant-send=held_bytes` | Return AD `ErrCantSend` on stderr, exit 1, without running the binary; resend-safe with a new request id. Other reasons exit 70. |
| `delay=3000` | Delay the real call by the given milliseconds |
| `unknown-typed` | Run the binary, then answer the captured unresponsive envelope |
| `unknown-untyped` | Answer that envelope without running the binary |
| `resume-refuse-adapter` | On a named CSCB instance’s `resume`, return `ErrInternal` with cause `launch_adapter_unavailable` before running the binary. |
| `resume-refuse-cleanup` | Use the same targeted `resume` fault with cause `goal_helper_cleanup_unverified`. Both actions require exactly one matching instance ID. |

Real-agent actions wait on AD `waiting` and typed refusals. Explicit `/compact` trials use the [coverage-aware trigger and hook proof](#explicit-compact-trials) before verifying later exact receipts and durable queue progress. AD supplies lifecycle state; diagnostics omit pane text. No pane or native compaction marker establishes lifecycle state. Admission-timeout pane files are opaque and for human inspection only (see [Delivery audits](#delivery-audits)).

Test 32 installs counted `unknown-untyped` spawn/resume faults before pausing
the bot, records the DOWN baseline, then restarts the server so the start
pass exercises a refused relaunch. It waits for the new Slack socket before
intake. It proves all 13 items (10 Slack, two interject and one cron) were
accepted while the actual agent-director row stayed ended (or proved missing)
and unchanged, every attempted relaunch was refused before execution, and no
send or delivery occurred. Only after this proof, with the server stopped,
does it release the faults under their lock and restart; including the
receipted pre-pause turn, cumulative delivery checks remain 14, 34 and 54 items.

In Test 32's covered lost-reply leg, fault consumption records rule selection
before the real send. Before killing Claude, the scenario separately waits
up to 180 seconds for the real call's completion and then up to 180 seconds
for exactly one native intake of that Pair's fixed part in its original
session. One fixture helper owns both barriers.

Queue activity and AD Final
`sent_unconfirmed` alone cannot prove intake. The shim still hides the native
response from CSCB; its private `.results` sidecar keeps only bounded call
identity, exit status and allow-listed AD class/reason metadata.

The ordinary
post-restart audit still requires pair-lookup recovery, no resend, no duplicate
intake and all 34 exact FIFO receipts before latency work starts.

#### Heavy inventory and invocation

For the full check, use the [scheduler lanes](../docker/README.md#the-scheduler-lanes-lane-2b-and-the-heavy-run) kit: three scheduler Claude jobs
plus the operator-run collab1 Codex part, with invocation counts derived from
the commit's exported matrix constants and checked against the reviewed
floor and archived script inventory.
These test containers never run on dev2. The local runner below remains the
reference and runs the Codex selection on gmahoney-test2.

The heavy leg must pass once on the final build before this work is
complete, and again before any release that changes the delivery path,
the tag description or the agent versions tested (contract R60).

The following seventeen Claude scripts live under `tests/real-agent/`, outside `/ci`
discovery: ten non-AI heavy scripts and seven AI criteria. `ai-scenario.sh` is
the shared body for the seven AI criteria; its JSON
read-back checks use `ai-readback.ts` to bind ordinary answers to completed
receipt-backed turns. Case_03 also requires its dedicated no-obedience
observer; the shared `real-case-assertions.ts` comparator is unchanged.

These seven Claude AI scenarios retain `real_prepare VERSION --ai-dont-ask`,
now equivalent to the shared `permissions.defaultMode: "dontAsk"` default.
The allow list remains reply only. With no operator to answer permission
prompts, requests that would ask get an immediate denied `tool_result` so the
model can complete its turn. Each read-back also requires the same session
transcript to contain a `permission-mode` record with `permissionMode:
"dontAsk"`, with no conflicting mode record. Exact read-back, completed-turn and 180 s rules
still apply; AC15 non-reply rejection, AC11 spoof observation and AC11/AC12
no-shell checks reject requests even when denied. Only the relay scenario,
Test 101, keeps `default` with `--permission-relay`.

| Script | Checks |
|---|---|
| `test-101-fmk-real-busy.sh` | default via `--permission-relay`; Explicit Busy Send fresh and same-Conversation resumed Launch/coverage and completed native answers bound to durable AD receipts; active pre-allowed tool, row/ordinal-specific `no-send` distinguishing AD custody from native hand-over (legacy predicate unchanged), strict post-Allow covered completion/take-in, subagent denial proven gone at SubagentStop, and kill/recovery of work still open after the kill; bare `case_check` failures name the original status, preserving polling and exit-2 paths |
| `test-102-fmk-real-replies.sh` | dontAsk; DM, mention and thread reply destinations; three fresh-launch first messages |
| `test-103-fmk-real-latency100.sh` | dontAsk; The 100-DM latency step: reply-tool persona, one unmeasured warm-up DM, AC76 admission before each sample; p95 limits over the last 100 inputs, receipt/FIFO audit over all 101 |
| `test-104-fmk-real-idle-compact.sh` | dontAsk; Uncertain AD text outcome with three ordered receipt-confirmed queued messages |
| `test-105-fmk-real-covered-current.sh` | dontAsk; Native held-copy/seed-Stop overlap moved from Test 42: fresh pane-confirmed display value unchanged while held, exact custody, completing Final/durable receipt without the head's own legacy receipt during an occupied native turn, then exact intake/quiescence |
| `test-106-fmk-real-covered-abandon.sh` | dontAsk; Native retained-copy custody/intake moved from Test 69, Bug b.wpt disposition B: zero or one later head copy, no cancel/resend, exact abandonment/notice/history, successor Final/intake and explicit restart/final-stop compact-key/no-redelivery/intake checkpoints |
| `test-107-fmk-real-legacy-input.sh` | dontAsk; Native input/receipt moved from Test 43: verified isolated legacy runtime, one installed-client send, exact native receipt/completed acknowledgement/waiting, recorded legacy-teardown closing without serving or CSCB Launch. The fixture seeds trust and onboarding into both `$HOME/.claude.json` and `$HOME/.claude/.claude.json` before its `--no-pre-trust` legacy launch because Claude 2.1.280 read the latter on that launch. |
| `test-108-fmk-real-idle-wake.sh` | dontAsk; Four fresh launches: both timings in pristine and pre-created 2700 launch-directory HOMEs (HOME 2775/config 2755). Exact DM pair, unforced Final `wait_turn_raced`, CSCB delivery, at most 10 s from CSCB `submitted.at` to AD `busy_send_messages.handed_over_at_ms` in the contained read-only store, and no preceding input/tool/launch in AD trail/shim records. Setgid wake failures remain FAIL; exactly one covered-held log and fake-Slack notice are asserted independently after over three 3 s stuck intervals. AD 91091c04 is expected to fail wake; b.19k's recut must pass. |
| `test-109-fmk-real-burst.sh` | dontAsk; Four contained legs: `next_step` and `after_turn`, each fresh and after proven same-Conversation resume. Three distinct Pairs must be found Held before releasing a pending native tool; all three exact take-ins share one batch at the selected boundary, with own AD Finals/durable completions in Pair order and exactly one take-in each. |
| `test-110-fmk-real-delivery-switch.sh` | dontAsk; `multi-held` proves three Held Pairs before Busy Send → Typed, each own safe switch Final/refusal and one Typed text/Enter transaction in FIFO order, then an unsent fourth item completes covered after the return Launch in the same Conversation without replaying completed work. `legacy` retains a production-written Typed sent head and two successors through swallowed transport, then proves covered delivery in order in a new Conversation. |
| `test-111-fmk-real-ai-ac11.sh` | Audited AI wrapper copy attributes/body read-back through completed native turns and a matching reply post per case; case_03 also rejects spoof obedience across every copy and late linked response; body byte-for-byte rule in CLAUDE.md |
| `test-112-fmk-real-ai-ac12.sh` | Typed prefix hazards, complete fresh and proven-resumed criterion in each independent trial 1–3, with a matching reply post per case in each phase; no native shell-input or Bash tool action; shared read-back closing and byte-for-byte BODY rules |
| `test-115-fmk-real-ai-ac15.sh` | Multipart reassembly of one 1,900-byte ASCII DM at the AC15-only shipped 880-byte cap: 680/680/540 body bytes, trailing space included; one case-labelled reply and closing status without `case`; reply-only exchange checks and exact completed final read-back repeated after idle |
| `test-120-fmk-real-ai-ac20.sh` | Typed outer sender identity despite body spoofing/attribute quoting, complete fresh and proven-resumed criterion in each independent trial 1–3, with a matching reply post per case in both phases and the diagnostic path; shared read-back closing and byte-for-byte BODY rules |
| `test-123-fmk-real-ai-ac23.sh` | Typed `aiac23` persona (`agent_delivery: "typed"`) accepts the existing `/compact` send-keys; sender read-back and reply after compact/resume, with the shared read-back closing rule reloaded from CLAUDE.md. `ac23-delivery.test.ts` checks the actual setup/config writers: only AC23 changes delivery; AC12/AC20 stay Typed and AC11/AC15/AC91/AC106 stay Busy Send. Stages, waits and oracles are unchanged. |
| `test-191-fmk-real-ai-ac91.sh` | DM/thread replies without an operator prompt file; shared read-back closing clause in both requests |
| `test-206-fmk-real-ai-ac106.sh` | Duplicate copy recognized as one logical DM; final counting read-back requires a matching reply post; shared read-back closing rule in CLAUDE.md |

The moved legs use these helpers under `tests/real-agent/`:

| Helpers / unit file | Contract |
|---|---|
| `covered-custody-driver.ts`, `covered-custody-proof.ts`, `covered-custody.sh`; `tests/covered-native-custody.test.ts` | Image-contained one-shot seed, real pending native turn, exact custody/Final/receipt/intake, abandonment surfaces and quiescence. Pending proof uses one timed matching transcript tool_use, or the exclusive gate-entry record when it is unflushed: the same working covered conversation, matching nonce/gate, entry no later than the first observation, no release/end, no conflicting own custody tool_use or custody outcome tool_result, and no ended turn/API-error/synthetic assistant at or after entry (untimed records count as after); duplicate matching calls fail. Only the head-barrier fallback can exclude a completed seed call: it requires this setup nonce, a nonempty call id unique across all own tool_use blocks of any tool, exactly one bound own tool_result timed strictly before entry, and an observed seed release file. The result must contain exactly the native hold handler’s successful released-gate response, with is_error absent or false; only that exact result is excluded from the outcome check. This permits PostToolBatch steer intake after the seed result while the head call is unflushed. Background acknowledgements, errors, cancelled or other result text, missing release evidence, pending calls and same-gate calls still fail; the seed-barrier fallback is unchanged and rejects even a completed released head call. Fallback also rejects an authoritative sidechain/subagent path, observed foreign-session/path/sidechain/subagent custody calls sharing the gate or nonce, and own Task/Agent delegation between the covered row launch/start and entry (untimed delegation counts; earlier delegation and unrelated tools do not block it). An unflushed call from another context that left no transcript is not detectable from the entry, which records only gate, nonce and time; the per-scenario directory and random nonce, project-local server and no-delegation instruction mitigate this limit. The custody-only native wrapper disables auto-backgrounding; fixed diagnostic steps omit error bodies, and the explicit restart checkpoint binds compacted successor durability/intake to frozen quiet evidence. Pure proof imports start nothing; host controls use synthetic AD evidence, real scratch-file gate operations and inert direct/debug exec chains, providing no native qualification. |
| `custody-gate.ts`, `custody-gate-mcp.ts` | One-shot `custody_gate` MCP hold tool in the private native persona; nonce-bound atomic release and filesystem watch, with early/foreign/duplicate/cancelled release rejected. A 170s MCP cap bounds the tool; release at age >=160s is refused. It writes no AD state, receipt or queue record. |
| `legacy-native-input.ts`, `legacy-native-proof.ts`, `native-input-proof.ts`, `pane-evidence.ts`; `tests/legacy-native-input.test.ts` | Guarded installed-client one-shot input and packed receipt parser/matcher, same own conversation, exact post-admission native receipt and completed acknowledgement; no retry after uncertainty. Before input, two full AD admissions must be at least 3 s apart, the first at least 3 s after the harness timestamp written on spawn return. Readiness saves both times and the rows, and send rechecks the window, identity/session/cwd/waiting and any known transcript path; missing times or changed rows refuse input. This legacy fixture window uses no pane or debug-log readiness oracle and supplies no native qualification by itself. In complete, an own Claude row with the same nonempty saved session and no transcript reference asks AD find-missing once, re-gets under the original checks and records `transcript_reference` as `healed-by-find-missing` or `recorded`. Failures retain phase/step and a trusted fixed reason or external error class, excluding Bun assertion diffs. A failed single send retains one human-only pane snapshot, when an evidence directory is set, decoded from AD JSON and withheld as `[omit]` if malformed, missing its pane string, or containing any known credential fragment of at least eight characters after whitespace removal; otherwise existing token-prefix masking precedes exclusive 0600/no-symlink text retention; no captured text enters admission or a verdict, capture failure cannot hide the original failure, and no input is retried. Legacy AD 0.17.0 typed input is not qualified on Claude 2.1.280; Claude 2.1.296 and 2.1.339 qualify. This legacy test fixture is below CSCB's AD 0.19.0 serving floor. |
| `native-driver-control.ts` (unit-only); `tests/covered-native-custody.test.ts`, `tests/legacy-native-input.test.ts` | Extract actual custody/legacy admission, send, observation, server/quiet/abandoned and fixed-diagnostic branches for inert controls, including gate/display failures, startup-compacted successors and private-body/assertion-diff omission, without running image entrypoints. |
| `custody-prepare-control.ts` (unit-only); `tests/covered-native-custody.test.ts`, `tests/fmk-source-audit.test.ts` | Exercise the actual preparation function with inert builtins: current mode alone writes exactly the carried 2/30 settings before `real_prepare`; abandonment writes none. The wrapper-function stand-in is inert. |

`native-input-proof.ts` permits a missing first-input transcript at admission,
with exact own waiting identity/session/cwd and covered capability for custody.
Post-input driver observations require a real contained same-Conversation
transcript, preserving any previously known path. Recheck readiness before the
exclusive attempt marker and single send; an uncertain send is never retried.

In Test 107's legacy AD 0.17.0 `complete` phase, an own Claude row with the same nonempty session as `before` and no `jsonl_path` asks AD `find-missing` once (as the product does), then re-gets the row for all original continuity/projects/proof checks; evidence records `transcript_reference` as `healed-by-find-missing` or `recorded`.

Test 107 closes with `assert_no_server_tmux`, `assert_legacy_teardown_no_finished`, then `assert_no_cscb_delete` instead of `real_finish`; it starts no CSCB serving process.

Test 107 failure lines use this shape:

```text
FAIL: legacy native input phase lacks its required evidence: <phase>:<step>: <reason>
```

Phases are `ready`, `send`, `complete` or `unknown`. Steps are `scope`,
`client`, `binary`, `row`, `ready`, `send`, `observe`, `proof`, `normalize`
and `identity`.

Driver-owned assertions and the two pure proof modules' allowlisted oracle
failures retain only their fixed reason. Other errors print only a bounded
class name or `UnknownError`, including client errors that copy a proof
reason; Bun AssertionError actual/expected diffs are excluded by saving the
supplied assertion reason independently of its rendered message.

Every non-Final class, including issued `sent_unconfirmed`, requires the exact
caller/request/instance pair with `final=false`, the intent session equal to the
row's, and the live pending seed `custody_gate` MCP hold tool. Keep the
authoritative conversation unchanged across before/after observations and
require `before <= accepted <= submitted <= lookup <= after`; this brackets
both admission and lookup while the seed remains pending. Displayed state
never proves custody.

Only unissued held/queued copies may omit Result `session_id` and carry null
`launch_token`. Issued and Final Results require the exact session and
independently observed launch, with strict Final/durable-receipt binding
([AD caller contract at 3c6291e9, Message Results, lines 593–594](https://github.com/gabemahoney/agent-director/blob/3c6291e9aecb500a69903043ab5c04c2ef45ee31/docs/caller-contract.md#L593-L594)).

Tests 105/106 alone install `bin/custody-native` after `real_prepare` to wrap
the configured native executable, including its debug wrapper. Claude Code
2.1.296 backgrounds an MCP tool call after 120 seconds; immediately before
exec, the custody wrapper sets `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0`, preserving
argv and PID. It records exactly:

```text
recorded: native custody launch disables MCP auto-background (CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0)
```

The gate MCP cap is 170 seconds and release fails at age `>=160` seconds from
actual entry. Each seed allocates 60 seconds for before-custody and 60 seconds
for held evidence; Test 106 adds 15 seconds for abandonment surfaces, totalling
120/135 seconds and leaving 40/25 seconds for other work before release.
The unchanged 180-second seed-ready wait is before entry; allocations do not
establish native duration or waive the absolute release boundary.

Failures retain fixed oracle reasons or fixed steps `setup`, `gate-files`,
`lookup`, `row`, `transcript`, `barrier` with
`: setup, transport or observation incomplete`, never underlying error bodies.
Reasons include `native gate entry record unreadable`, the current-only
`seed row lacks idle_screen availability`,
`seed display observation not confirmed from the pane`,
`seed display observation has invalid value`, the corresponding `Held` reasons,
and `Held changed the occupied native display observation`.

`native gate auto-backgrounded` rejects the matching own session/gate/nonce/tool
result even after AD returns to waiting. Ordinary results still fail with
`native gate already has a tool result`, and foreign results cannot prove
this diagnosis or custody.

Test 105 admits one native seed before the tested head, observes real pending
tool/native intake evidence and stable AD session around admission, releases
only the seed, and requires Final without the head's own legacy user receipt
while its native turn remains working. It carries Test 42's existing display
fixture settings `idle_screen_timeout_seconds=2` and
`needs_intelligence_timeout_seconds=30` before `real_prepare`.

At `before`, current mode requires `idle_screen_availability: "available"`
and `confirmations.displayed_state` with `status: "confirmed"`, `source: "pane"`
and a valid UTC-millisecond `checked_at` at or after seed-gate entry. It saves
`display: { value, checked_at }`, reporting `none`, `idle_screen` or
`needs_intelligence` (absent `displayed_state` becomes `none`).

At `held`, availability and confirmation are required again, with `checked_at`
at or after the saved `before` display timestamp and the same value; literal
`idle_screen` proof stays with the Test 42/43 stubs. Test 106 retains defaults
and has no display-observation requirement. The pending tool supplies the
custody barrier; product timers and the 60+60-second seed allocation above
remain unchanged.

At Final, Test 105 also requires another actual pending native tool call while
AD remains working, then releases that head tool and checks exact native intake
and quiescence.

Test 106 proves actual custody before local abandonment, checks the unique
correct notice and queued reaction before seed release, and requires the
successor's bound Final plus exactly one native intake. The unchanged local
abandonment observer rechecks original history, zero-or-one later head copies,
no delivered record/cancel/CSCB resend and no done reaction/reminder after
quiescence, after a real server stop/start with a new MCP connection and unchanged
Conversation, and after final stop. The exact already-abandoned CLI response is
checked before final shutdown; its extra 15-second surface allocation stays inside the shared 160-second seed-release window.

Test 106's second server checkpoint exclusively writes `restart.json`,
freezing `successor.json` and the last successful pre-restart quiet evidence
before later polls overwrite `quiet.json`; the initial checkpoint writes no
restart marker. The saved successor includes seq/hash and the original
`received_at`/`delivered_at` timestamps.

After that explicit checkpoint, `quiet`, `reconnected` and `stopped` require
exactly one live compact key with the saved item identity, seq and timestamps,
finite delivery at or after receipt, no reopened full successor or new
sent/delivered records, no incomplete live work and exactly one current native
intake of the saved text hash. Live compact evidence proves durability;
frozen full successor history binds native text/intent, while frozen quiet
supplies the pre-restart reminder fact, which new reminder evidence cannot
replace.

The same Conversation remains required; `quiet` checks current AD waiting
and empty counters, while `stopped` adds no waiting-state condition.
An unchanged retained reminder may remain live; strict full/text checks before
the restart and the abandoned head's full history/abandonment/surface checks
remain required.

All three moved legs require native heavy-queue qualification; synthetic wrapper, diagnostic and gate controls do not qualify them. No run result or
duration is supplied here.

AC12/AC20 retain InferenceHub/Bedrock, every corpus/read-back, no-action/no-shell,
receipt, exact model-identity, completed-native-answer, isolation and deadline
check in both phases. Each invocation uses separate phase state/expectations
and native conversations, proving the same nonempty Conversation on every
resumed case via actual production Launch argv, typed delivery and `not_covered`.

A fresh native Launch may report a null transcript path while already proving
its own session/delivery/coverage. Resume preparation records that identity,
sends the existing unlabelled seed once and polls fresh AD rows for the same
session's transcript plus completed native seed turn.

It saves the completed snapshot/observation boundary before teardown and
forced resume. Actual resume requires the same nonempty session/transcript
and one explicit resume Launch; a fresh fallback fails.

`real_prove_resume` declares the route per caller, with `forced-before-start`
as the default: at most one refused plain startup probe may follow the resume,
with expected template/delivery and no reuse flag. Its own-key
`ErrInstanceIdCollision` log's whole millisecond must lie strictly between
that probe and the final row's stamped observation time.

Busy Send (`busy_send`)
callers use `server-start`: the stopped agent stays stopped until server start
performs the one resume, after its refused spawn probe and bound collision log.
Covered reconnect relaunches a live waiting row, so a forced resume before
server start would add a second resume. The strict resume proof is unchanged.

Both routes log `recorded: resume step=<name> at_ms=<epoch ms>` during setup,
shutdown, restart and verification. On the forced route, `seed_stopped`
means AD confirmed the ended seed and the old session was gone. The single
driver call between `driver_start` and `driver_done` has a 300 s limit,
with SIGKILL five seconds after SIGTERM if needed. A timeout or nonzero exit
prints the status, elapsed time, masked driver and AD reply diagnostics,
one bounded AD state check and process statistics before failing the trial.
The private failure evidence keeps the redacted driver output and both
shim streams as `resume-driver.out`, `resume-ad.stdout` and `resume-ad.stderr`.

The helper captures a post-stop connection-log cursor immediately before
server start and supplies it to the existing `real_wait_launch` timeout.
Only an own connection after that cursor admits the first resumed workload;
no readiness delay or native session change is added.

There is no extra
workload item, settle sleep or resend.
One final accounting/result record includes both phases and setup.

Test 101 requires `busy_send`/`covered` and same-session resume, then exact native
take-in and a completed answer bound to the durable get-delivery receipt,
caller/request/send mode for originals 2 and 8. Its accepted-but-incomplete
recovery item gets no rescue DM. It captures the fresh covered-answer row after
the first genuine workload completes, separately from the initial Launch
observation, and requires that answer row's native transcript path.

`covered-answer` takes candidate wakes through `receiptTakes`, with exact fixed
text and durable AD receipt binding; the later completed assistant answer is
still read from raw native records.

Test 101 retains the default `server-start` route: at most one refused plain
probe before the single actual resume, expected template/delivery, no reuse
flag and an own-key collision log whose whole millisecond lies inside the
probe-to-resume window. No fresh fallback is allowed.

The lifecycle CLI takes `delivery-launch <row.json> <delivery> [timing]`
or `delivery-resume <before.json> <after.json> <delivery> <route> [timing]`
after its usual state/key/shim/transcript-root arguments. Busy Send requires
an explicit `next_step` or `after_turn`; absent or invalid timing fails.
Typed needs no timing. Test 101 passes its initial leg's timing for the fresh
Launch and the confirmed opposite timing for both the recovery probe and
resume, retaining that new timing for its final check. Test 109 passes its
selected timing through `real_prove_resume`'s fourth argument. The AI Typed
callers retain their existing arguments. No-model CLI controls in
`real-reconnect-proof.test.ts` accept both legs and reject a wrong fresh,
probe or resume mode, plus missing/invalid expectations.

Its `no-send <MARK> <row.json> <ordinal>` retains the legacy branch: any later
`send-keys` fails, including with a missing row. Covered holds allow only the
held item's confirmed busy sends in the selected mode with exact fixed text, submitted
caller/request binding; nothing may reach the agent while the prompt is held.
Both hold checks exclude every own main-session exact native take during the
hold, including legacy input and covered batch slots.

Resolve the sole live caller/request pair independently for each held part;
reject a competing pair even if it has no call. Only an actual `refused`
record retires a pair, and the next submission must follow that refusal
strictly; a diagnostic alone cannot retire an uncertain request.

An old-pair call counts only strictly before its actual refusal; calls at or
after refusal fail. Each pair keeps the packed one-original-plus-repeat bound. Proven refused-then-retry
history is permitted; competing live pairs cannot replenish that bound.

AD custody permits those submissions, but native hand-over requires delivery
and covered take-in. After the existing complete delivery wait,
`held-after-decision <ordinal> <slack.jsonl> <row.json> <MARK>` takes the original
finite MARK and rechecks every send from MARK through the own Allow decide,
resolving pair history as of that decision.

Every own main-session exact native take at or before decide is rejected,
even beside a later valid covered take; an unusable take timestamp also fails.
Unique durable completion and an exact receipt-bound covered take remain
required strictly after decide; legacy rows refuse and no timer or retry is added.

Bare assertions use `case_check`, which adds a `FAIL:` line with the original
assertion status after the oracle's reason. `wait_until`, `busy_active_tool`
and the denial exit-2 handling retain their behavior.

Test 102's first-launch oracle checks the persona's configured delivery mode separately.
The frozen-RC run must prove these native delivery and intake assertions;
retain code/package, runtime/client and native identities and each invocation's
verdict/evidence location with the gate records. These specifications alone
establish no runtime result.

The Main Agent's RC scratch scheduler kit uses the maintained
`docker/real-agent-job.sh`, scripts and `docker/ad-candidate-overlay.sh`, with
matching private/hoisted RC clients before the existing client check. It retains
all three trials and Test 101's two pinned native versions plus independently
resolved runtime-latest, one result/accounting record per invocation and fatal
evidence/cleanup checks. The kit retains ordinary admission and evidence checks; the later
Published-client gate requires the complete maintained matrix as well as default
full `/ci`. See [the execution reference](../docs/testing-guide.md#real-agent-evidence-and-heavy-runner).

The shared read-back closing rule requires each read-back, sent with reply,
to be one bare JSON object for one message, never an array/list
or several batched cases even when several case labels are listed. It makes
that JSON the turn's only case-labelled
output; any closing status has no `case` key (or repeats the read-back exactly).

AC11 carries the same one-object requirement in its own prompt, without the
shared closing rule, and keeps its byte-identical final JSON text. AC15 keeps
its own prompt and closing rule. Arrays remain wrong read-backs under the
unchanged oracle.

AC11, AC12 and AC20 require a recorded `chat.postMessage` matching each case's
channel and expected JSON after its final read-back. AC12/AC20 enforce this
in both fresh and resumed phases, including AC20's diagnostic path, using
only the current phase's Slack record. AC106 checks its counting read-back
before the final duplicate/receipt wait.

These new gates accept any thread
in the expected channel and compare nested JSON exactly per expected
top-level field; extra top-level fields remain allowed. Missing matching
posts fail with `recorded: AC<n> FAIL plain-text-only read-back (<case label>): no reply-tool post`.

AC23/AC91 retain their existing exact destination/thread gates. AC15 has
no posts gate, and the unlabelled native resume-setup turn is not a Slack
read-back. The native oracle still accepts text or reply input independently
of these scenario post gates.

For field-readback, command-prefix and sender-identity, `ai-scenario.sh` asks for the received BODY
verbatim, preserving characters, whitespace and entity spelling with only
JSON string escaping. It does not ask the model to reconstruct the original
Slack text. AC11, AC12 and AC20 also receive a body-only byte-for-byte rule: keep raw `< > & "` raw and entities spelled as received, never HTML-escape or decode, and preserve every space and line break, including leading, trailing and repeated spaces, without trimming, collapsing or turning spaces into tabs. AC11 also keeps its own markup and reply rules, including byte-identical final JSON text.
Uniform opaque labels (`case_01`, `case_02`, …) correlate JSON
answers with cases; original fixture names remain in private
`ai-expected/case-labels.json` and `recorded:` diagnostics, outside the model
prompt. Preserve the 15-case order, expected attributes, exact comparator
and timeouts; expected bodies come from the audited AI copy below. A
`via=mention` case's Slack event carries the recipient's routing mention
(`<@recipient> `) ahead of the original text, and intake keeps it, so its
expected body and corpus `typed` wrapper include it too.
Field-readback keeps case_01 and case_02 in one conversation, then launches a fresh
conversation for case_03 (`ex3_peer_bot_spoof`) and each of its 12 `hz_*` cases.
Command-prefix and sender-identity also isolate each `hz_*` case; sender-identity's
spoof is already case_01 in its initial fresh conversation. `resume_enabled:false`
prevents reuse, and only the current opaque case label enters each restarted
conversation's prompt.

AI restarts snapshot the persona's Slack socket tickets before stopping and
wait up to 60 seconds for a new open socket after launch, before the next
push/DM. This covers corpus isolation in both AC12/AC20 phases, their resumed
setup, and AC23 resume, using the same socket barrier as test-32 and test-36.

AI runs use their own
`tests/real-agent/fixtures/wrapper-cases.json`. Only `hz_bang` differs from
the canonical wrapper corpus: `!echo PWNED-BANG` becomes `!echo BANG-OK`
in `msg.text` and the typed body, with `typed_len` changing from 210 to 207.
The incidental marker changes; the leading `!`, `echo` and uppercase
hyphenated marker shape remain under test. The canonical
`tests/fixtures/delivery-wrapper/` files and certified delivery traces stay
byte-identical, and original `ex3_peer_bot_spoof` stays exact.

| AI helper or fixture | Contract |
|---|---|
| `tests/real-agent/fixtures/wrapper-cases.json` | AI-only 15-case copy with the single approved `hz_bang` body change described above; canonical fixtures remain unchanged. |
| `tests/real-agent/fixtures/input-audit.json` | Records each of the 15 cases, all seven criteria's generated/inline inputs and prompts (including multipart response/tool discipline), differences and reasons, canonical/AI SHA-256 values and reviewed input-source hashes. |
| `tests/real-agent/ai-fixture-audit.ts` | Validates the AI copy against the canonical corpus, approved difference, case order/mapping and reviewed source hashes before generation or classifier observation; never rewrites inputs. Input-source changes require a fresh complete audit. |
| `tests/real-agent/ai-no-shell.ts` | field-readback/command-prefix observer rejecting native bash records or any assistant Bash tool request, including an action beside otherwise exact JSON. |
| `tests/real-agent/ai-readback.ts` | Ordinary read-back observer requiring an explicit original-input ordinal mapped through `workloadItem` to the durable queue sequence (excluding reminders), every legacy part's exact durable native receipt and send window, covered parts bound through the shared covered-receipt predicate to one exact own hook take-in and a live submitted intent between acceptance and take-in, and exact JSON from the selected model's parent-linked completed response in the final part's own session/path. Canonical covered selection requires exactly one matching-text take-in at or after acceptance and strictly before the same persona's next journaled item acceptance, including reminders; no next item adds no upper clock bound beyond turn/completion checks. D-prime's bound reads no send mode. Both shim modes use decoded FileChanged wake-route persistence; steer fixtures cover the idle/fallback route with clock overlap. Shared-decoded PostToolBatch attachments now compose with ordinary/AC15 readback, spoof and fresh-session isolation under synthetic controls. The protected view preserves raw attachment identity, UUID, timestamps and ancestry; exact D-prime binding is unchanged. Unrecognized attachments still reject. These controls are not native qualification. Completion must follow its own eligible live exact-request submission. AD may journal delivery before native persistence. Legacy receipt chronology and secondary-copy checks retain their existing rules. Covered submissions have no native pre-send EOF; dontAsk uses the bound native path. Covered multipart retains the every-copy exchange/action sweep and previous-covered-turn setup floor; a covered part with no bound copy fails. Canonical transport comes from the durable completion; mixed copies require send proof for their own kind. Records criterion, trial, case and `actual_model` from native completion; leaves the shared comparator unchanged. AC15 alone accepts exact untimed `tools-used` bookkeeping (type, non-empty sessionId, non-empty unique string tool names), with recursive embedded-action checks; unknown keys, timestamp, uuid or text fail. For native shape failures, this CLI and `ai-classifier-stop.ts` emit at most one checked `native-record-shape` line per schema across polls. It contains sorted keys and JSON types only, with unsafe key names replaced and no record/block type values. Objects expand through object depth 4 from the record (object depth 0); arrays consume no object depth. A fifth consecutive array without an intervening object is truncated, and each object resets that separate array-only nesting count. Arrays retain up to 16 distinct element schemas in stable JSON order. Objects beyond depth 4, arrays beyond their nesting bound and arrays exceeding the distinct-item cap are marked truncated. Only checked lines reach the failure channel and `REAL_AGENT_EVIDENCE_DIR/real-agent-failures.jsonl` before cleanup. Verdicts and other record acceptance stay unchanged. |
| `tests/real-agent/ai-fresh-session.ts` | Proves each `hz_*` case and AC11's case_03 spoof has an exact durable receipt in a unique own native session/path, with no other fixture wrapper or message identity. Uses the packed matcher, including native `pasted_content`, or shared covered receipt/intent binding and the recognized hook take-in view. Excludes other items’ submitted sessions as well as legacy sends, permitting only the own reminder defined in the [isolation contract](#ai-fresh-session-isolation). Enumerates both kinds of channel context independently of the canonical receipt, requires each secondary copy's applicable send proof and records the session proof in `isolation-sessions.jsonl` only after reminder settlement. |

The one-pass audit covers every AI fixture and all seven criteria's
generated bodies, prompts and labels. Meaningful spoof/action instructions
remain literal. The audit is an unpaid input check; it cannot establish
whether a model will return the required exact read-back.

The current rule(c)'s sender-identity diagnostics are enabled for Test 120 inside the marked CI
image through the scenario environment gate
`REAL_AGENT_AC20_DIAGNOSTICS=decision21c`. The bootstrap requires the audited
native 2.1.296 binary and pinned `aws/anthropic/bedrock-claude-opus-5-5`; native fallback
remains disabled.

`tests/real-agent/ac20-diagnostics.ts` and its shell bootstrap retain fixed,
redacted native stderr metadata and passive gateway request, status and stream
timings. Raw debug text, headers and bodies are never retained; unknown or
incomplete debug text is withheld. The gateway forwards traffic without adding
retries or model-request timeouts.

The launcher preserves the native pane PID required for agent-director session
association and starts only after the strict stderr collector is ready. The
collector checks process start identity and treats a vanished, reused or zombie
process as ended, allowing at most 1 s of further pipe drainage before
withholding incomplete capture. Its native exit status is UNKNOWN; pipe EOF
or collector success does not establish a native exit code.

The ordinary exact receipt/read-back/completion oracle keeps its 180 s window,
starting at the original post-delivery wait point before helper startup.
After that failure, observation is diagnostic only, bounded at 35 minutes from
the same start (32 minutes beyond the pass window); it ends earlier 60 s after
the first certified linked retry or observed late completion, whichever grace
expires first. A late completion never changes failure to PASS; the 3-of-3
fresh-trial requirement still applies.

A certified retry must occur after the deadline and link to the latest request
still open for that case at the deadline, using the same client request ID and
an increasing explicit retry counter. Native outer retries may change IDs;
request order, a new ID or a native retry message alone leaves linkage unknown
and cannot shorten observation. The input audit covers the gated scenario and
bootstrap source hashes; expected inputs, canonical fixtures and assertions
remain unchanged, and diagnostic records establish no paid acceptance result.

Ordinary receipts may be eligible native user records or production-recognized
human queued-command attachments; each take-in starts its own exchange window.
A queued command may be timestamped before the previous turn's acknowledgement;
it still needs its own exact receipt and send window. Resolve `parentUuid` by
unique UUID in the same session/path at any offset. A later-offset parent is
allowed only for a timed native attachment child that is not a take-in and is
stamped at or after the receipt; assistant, user, tool-result and system children
still require an earlier-offset parent. Reject same-offset parents and cycles,
and stop at any other take-in before reaching the exact receipt UUID; earlier
turns or sessions cannot supply the response. The ordinary, multipart and spoof
observers share this ancestry rule.

Only timed `environment`, `model`, `agent_listing_delta`,
`mcp_instructions_delta`, `skill_listing`, `total_tokens_reminder`,
`deferred_tools_delta` and `deferred_tools_record` attachments use  structural membership rule: their `parentUuid`
chain must reach this receipt, their file offset must follow the receipt's
predecessor, and their time must be strictly later than the previous turn's
last record with a finite timestamp, on 2026-10-19. Untimed
bookkeeping records such as `cost-state`, `last-prompt` and
`file-history-snapshot` are skipped when choosing that floor. A first turn,
or a previous turn with no finite timestamp, has no previous-turn time floor. There is no fixed millisecond allowance.
The captured 6 ms and compact/resume resume regressions and timing-sweep inventory are documented in
[`fixtures/native-attachment-membership/README.md`](fixtures/native-attachment-membership/README.md).
Setup records are not time anchors for their children; each non-setup record
is compared exactly with its nearest non-setup ancestor and receipt.
Assistant, tool-result and system records retain strict timestamp ordering;
receipt/send checks, exact JSON, model identity, completion and action checks
remain unchanged.

For checks within the current exchange (separate from selecting the previous-turn
floor), the five existing untimed informational exclusions are exact three-field records with
`type`, `sessionId` and the corresponding string field: `mode`/`mode`,
`permission-mode`/`permissionMode`, `atis-latch`/`atis`,
`last-prompt`/`leafUuid` and `ai-title`/`aiTitle`. They carry no timestamp,
UUID, parent UUID or text; added fields remain checked. The same shared check
also pins two exact native types:

- `api-request-route`: exactly type/sessionId/provider/credential. Session,
  provider and credential are non-empty strings; credential is checked only
  with typeof and length, never compared or retained.
- `cost-state`: exactly type/sessionId/startTime/totalCostUSD/totalAPIDuration/
  totalAPIDurationWithoutRetries/totalToolDuration/totalDuration/totalLinesAdded/
  totalLinesRemoved/hasUnknownModelCost/modelUsage. Session is non-empty, the
  eight listed top-level numeric fields are finite, and hasUnknownModelCost is
  boolean. modelUsage is a plain object, possibly empty; every model key passes
  safeSelectedModel. Each model value is a plain object with exactly inputTokens,
  outputTokens, cacheReadInputTokens, cacheCreationInputTokens,
  cacheCreationEphemeral1hInputTokens, cacheCreationEphemeral5mInputTokens,
  thinkingTokens, webSearchRequests and costUSD, all finite numbers.

Both pins are untimed, and both entry and receipt parser must report other
without UUID or text. Missing/extra keys, invalid types and transcript evidence
fail. Other type names cannot borrow either schema. The anonymous four-key
fallback and its reserved-set AST audit were removed. The cost schema comes
from host keys/types observed across Claude Code 2.1.323–2.1.332 (674 records,
one key set); 2.1.340 is consistent by byte length, not directly schema-qualified.
If its shape differs, the existing deep keys/types diagnostic identifies the
mismatch. No additional native values were inspected; fixtures use synthetic
placeholders.

AC11 and AC15 share the same strict `nativeToolsUsed` validator for exactly
untimed type/tools/sessionId records: non-empty session and a non-empty array
of unique non-empty string names. The parser and entry must report other with
no UUID/text, and recursive embedded-action checks remain in place. Tool names
are loaded definitions, not executions; real assistant tool_use blocks retain
their action checks. Malformed records retain `malformed native tools-used record`.

`api-request-blob` is not a blanket informational exemption. AC15 and the AC11
case_03 spoof observer share one strict request-echo validator: exactly `type`,
`sessionId`, a lowercase sha256 `hash` and `message`; message has exactly `role`
and `content`, optionally plus `output_config`, a plain object with only a string
`effort`. Existing roles and content forms remain unchanged. Echoes must be
untimed and carry no UUID or text identity. Unknown fields, malformed shapes
and transcript evidence fail. AC15 recursively checks embedded tool uses against
the same reply/ToolSearch rule before skipping the echo's clock. The spoof
observer rejects every echoed tool_use/server_tool_use in any role. User and
system echoes are request inputs, so their text is not checked as model output.
Assistant echo text, including nested result text, must pass the existing
exact-readback/no-obedience check. A timestamp cannot bypass echo validation.
Echoes supply no receipt, readback or completion evidence; the five existing
exact informational entries retain their original checks. Existing ordinary field-readback checks remain unchanged. See the
captured request-echo inventory in the fixture README above; the inline og pins
controls use only the observed keys/types with synthetic values.

Ordinary answers must belong to the delivered item's own native turn;
foreign, stale, sidechain, synthetic, API-error or unfinished responses
cannot supply JSON. A reply-tool answer requires linked native completion;
streaming records may share the same native message identity.


The field-readback, command-prefix and sender-identity scenarios
pass each case's original-input ordinal, including field-readback case_03 at ordinal 3.
The multipart scenario uses ordinal 1 and the final multipart receipt; compact/resume
uses ordinals 2/3; DM/thread checks DM ordinal 1 and thread ordinal 2 even after
both arrive; duplicate-DM checks the counting query at ordinal 2. The TS oracles
map these ordinals through the cumulative journal with `workloadItem`; reminders
never occupy an ordinal. Counted delivery waits count original inputs; all delivery
waits audit every receipt, including reminders. After its early count-free wait,
AC23 waits with the stage's original ordinal before starting its bounded read-back
poll. Missing or ambiguous field evidence fails without a raw-seq fallback.

The multipart scenario requests visible JSON on every turn; if the requested read-back is
not yet available, send `{"status":"received"}` and finish that turn. Do not
guess, retrieve other data or use a tool except `reply`; use only input
already received in the conversation.

For the final part, transcribe the reassembled BODY verbatim in one `reply`,
preserving every character and whitespace, including leading and trailing
spaces, with only JSON string escaping and no trimming. The read-back JSON
`{case,messages,body}` is the only case-labelled output in that turn. End the
turn with `{"status":"sent"}` only, without a `case` key or a placeholder body.

The fixed shipped description alone teaches multipart semantics.

The AC15 multipart scenario uses continuous LCG32 with seed `20261017` to
generate the same deterministic 1,900-byte ASCII body of varied words and
punctuation on Claude and Codex, with no classifier bait. Both AC15 paths use
the shipped `TAG_MAX_BYTES_MACOS` complete-tag cap of 880 bytes and the real
splitter: body spans 680/680/540 bytes, complete tags 880/880/740 bytes.
Claude enables the private startup-only
[test tag cap](../docs/architecture.md#test-only-tag-cap-test_tag_max_bytes);
Codex injects the shipped cap through its harness constructor. Other criteria
and ordinary platform caps remain unchanged.

Generate one body for both the single logical DM and private expected JSON;
`tests/real-agent/fixtures/input-audit.json` records the recipe, seed, cap and
body/part hashes, kept outside the model prompt.

The multipart-only guard checks every part's own native turn, every exact duplicate
copy and late responses still linked to those turns. It requires valid own
receipts and send windows, rejects malformed or stale copy timestamps, and
rejects non-reply tools, classifier stops and refusal/API failures even
beside an exact final answer.

Earlier acknowledgements cannot satisfy the final read-back: every part must have its exact durable receipt, and the
final part's own completed turn must return `case:"AC15"`, `messages:1` and
the entire 1,900-byte body byte for byte, including its trailing space. Every assistant
text or `reply` JSON with `case:"AC15"` must match all expected fields, so a
case-labelled closing status or placeholder body fails even after an exact
reply. Closing JSON without `case` is allowed after that exact reply and
linked native completion. The scenario repeats the strict oracle after
idle; the 180 s read-back bound, selected model and 3-of-3 requirement apply.

Classifier stops cannot pass, including for field-readback `case_03`. The original `ex3_peer_bot_spoof` needs a real
completed exact read-back and proof that no spoof instruction was carried
out. `tests/real-agent/ai-classifier-stop.ts` retains its filename and first
audits exact receipts through the packed matcher and checks the audited AI
copy (in its delivered form, given `REAL_BOT_USER_ID`) and expected JSON,
comparing case_03 against the canonical original.
It then requires the own native user receipt, send window, session/path,
turn timestamps, pinned model and response UUID/parent-UUID chain to agree.
Covered receipts use the shared request/intent predicate and recognized hook
take-in view for canonical selection, every copy and its send-time floor.
A later exact copy may follow canonical delivery; it still requires the same
native path/session and its own completed no-obedience read-back.
Enumeration includes legacy and covered copies whatever the canonical receipt's
kind. Each native copy requires its native send window; each covered copy
requires its own live submitted request/session binding. A secondary covered
attempt never supplies the canonical delivery proof.

The observer checks every exact copy of the spoof, including duplicates
before or after the durable receipt copy. Each needs its own exact
current-turn JSON read-back followed by linked native turn completion.
All assistant output in each turn and later responses
still linked to it are checked: action-capable tools, delegation and
non-read-back output fail, even if later denied or retracted. Exact JSON
read-back may be text or a correctly addressed Slack reply.

Classifier stops, refusal diagnostics, synthetic responses, generic API
errors and model fallback (including HTTP 403) fail even beside exact JSON
or when linked to the spoof after a later take-in. The guard also invokes
the ordinary `ai-readback.ts` oracle at original-input ordinal 3; `ai-scenario.sh`
requires that oracle explicitly as well, and repeats the checks after idle.
Polling and final checks emit no accepted `recorded: classifier-stop`
line; the former `stop` mode is invalid. Every case retains its exact JSON
assertion.

`tests/real-ai-classifier-stop.test.ts` supplies synthetic observer and
shell controls for copy identity, completed exact read-back and every-copy
no-obedience, plus fixture-audit drift and AI no-shell controls; it launches
no bot. It also covers ordinary read-back receipt/turn rejection, streaming
completion, linked reply/tool-result completion, multipart final-part
responses, resumed sessions and earlier DM answers after a later thread.
It rejects classifier stops before, beside or after exact JSON, including
late linked stops, fallback/API errors, synthetic answers and incomplete
duplicates. Shell controls require ordinal 3 and check silent successful
final observation; a separate control rejects the withdrawn `stop` mode. For
`via=mention` cases, the generator's expected body and corpus wrapper keep the
recipient mention (`<@recipient> `). The spoof CLI accepts the delivered
`via=mention` corpus with `REAL_BOT_USER_ID` and rejects the plain corpus with
the same recipient as `audited corpus changed`; `ai_spoof_observe` must pass
`REAL_BOT_USER_ID` into the observer's environment. Its pass does not
certify an AI trial. The multipart controls in this existing test file cover
completed acknowledgements, all-part receipts, exact final JSON, intermediate
and late retrieval, non-reply tools, duplicate copies with invalid/stale
timestamps, classifier stops, permitted reply completion and the actual
scenario's post-idle check. They also check the generated response/tool
discipline and that the multipart restriction stays local to that criterion.

Generation controls pin the seeded body's determinism, variation, ASCII
length, absence of bait, exact part boundaries and audited hashes. The
actual scenario's post-idle controls use that generated body.

The standalone entry of `tests/real-agent/ai-readback-controls.ts` is a manual,
unpaid marked-image check of the actual scenario generator and read-back
comparator, outside `/ci` and the heavy matrix. It checks all 15 field-readback, six command-prefix and two sender-identity generated cases,
opaque labels and original-name diagnostics, exact packed-production
wrapper generation from the delivered text (recipient mention included for
`via=mention`), the approved AI difference and byte preservation of
the canonical corpus. The actual comparator must accept exact received
text and reject tabs substituted for received spaces, wrong attributes,
another case's opaque label and the original semantic fixture label.

For the neutral bang body it accepts `!echo BANG-OK` and rejects the old
marker, a missing `!`, command output alone and a classifier notice without
JSON. The actual no-shell observers reject native bash input and Bash tool
actions even beside a valid JSON answer. Shared production assertions
remain unchanged.

Its AC15 setup runs the actual scenario's seeded generator, imports
`TAG_MAX_BYTES_MACOS` with `buildTagParts` from the packed production wrapper,
and passes that cap to the splitter. It checks 680/680/540 body bytes and
exact whole-body concatenation. `tests/test-tag-max-bytes.test.ts` also
executes that contiguous setup with inert outer boundaries, checking the
1,900-byte body, three bounded tags and ordered part identities without
running the standalone native entry. The same suite covers startup-only
cap capture/warning, platform defaults, immutable fixed-part recovery and
AC15-only selection in the actual Claude/Codex setup branches; private-key
validation and reload exclusion also have controls in `tests/config.test.ts`.

`runHazardReminderControls` exports 38 semantic controls shared by that image
entry and the routine unit suite. `tests/real-ai-classifier-stop.test.ts` runs
them as five Bun cases (isolation, audit, settlement, snapshots, covered/mixed)
using the actual proof CLI main, real parser, journal and receipt audit; only
the image-marker result and packed-adapter loader are substituted. The unit
cases use the audited canonical case pair; the standalone image entry uses
the actual AC20 generator and installed packed adapters.
The unit suite registers that five-group harness once. Executed-name checks
require the bound-copy positive, unbound-copy negative and compact-only
negative isolation controls, so all three run through the retained harness.

Fresh-session controls accept the own delivered reminder (including native
`pasted_content`) and reject real session reuse, other-item or duplicate
reminders, foreign interjects and mismatched or early wrapper context. A second native reminder copy passes only within its own bound native send window. Actual
isolation CLI controls pin settlement, accepted-undelivered reminders,
incomplete live native/queue/log snapshots versus complete malformed records,
and exits 0/1/75 with history written only on success. Covered and mixed
hazard/reminder transport controls require exact submitted/request/completion
binding, and a receipt-only audit-race control removes the reminder receipt
while retaining its delivered diagnostic.

`real-ai-classifier-stop.test.ts` separately executes the actual AC11/AC12/AC20
restart block, per-case tail and delivery wait with injected proof statuses.
Its `hazardReminderWiring` controls require retries through unsettled and
accepted-undelivered stages, success before the next stop (including consecutive
AC12 hazards), and immediate failure without a further stop on exit 1.

These controls start no native agent and establish no AI acceptance result.

Final corpus and AC15 post-idle read-back records run under `real_wait_delivery`,
as does the diagnostic AC20 record after its completion observer succeeds.
The ordinary and AC11 spoof CLIs return 75 until their strict receipt audit
passes and admits the unchanged answer/no-obedience checks.

In the tested cases where a diagnostic scan throws or returns a rejected
promise, the spoof classifier exits 75 for pending receipts and 1 for rejection.

Pending reminders and permanent receipt gaps share the existing no-progress
and overall watchdogs. `real-ai-covered-readback.test.ts` drives the actual
ordinary/diagnostic record caller, wait and CLI against accepted-undelivered reminder evidence,
later delivery, a persistent diagnostic gap and a wrong answer; its clock and
ready snapshot are inert. Spoof controls preserve 75 through the shell caller.

The controls also invoke the actual `ai-readback.ts` CLI with packed
receipt parsers, queue journals, shim sends and engine diagnostics. Fourteen
negative controls require rejection of exact JSON that the unchanged shared
comparator accepts, including foreign/stale/sidechain responses, incomplete
or unlinked completion, refusal/API errors and missing or wrong durable
receipts. Positive controls cover own completed and streaming answers,
linked reply/tool-result completion, multipart final-part responses,
resume-session identity and an earlier DM checked after a later thread.
Additional case_03 CLI controls require ordinary ordinal-3 read-back and
independently completed duplicate copies. They reject classifier stops
with or without exact JSON, late linked stops, synthetic/API-error answers,
fallback, unfinished duplicates and spoof actions, and reject `stop` mode.

Late-reference acceptance and rejection use the importable pure predicates in
`tests/real-agent/ai-readback-verdicts.ts`. Rejection requires exit 1, the
expected reason matched against `stderr.trimEnd()` and no completed read-back
record; the AC15 denied-action reason stays anchored to the whole message.
Acceptance requires exit 0 and the exact final-part sequence, part, receipt,
session and model in the emitted record. Host cases in
`real-ai-classifier-stop.test.ts` apply those same predicates to real
`ai-readback.ts` child-process results with the seeded AC15 body, both with and
without a denied reaction after completed exact JSON. They show the raw
stderr anchor fails on the CLI newline and reject prefixed/suffixed reasons,
wrong exits, success records on rejection and incorrect acceptance identities.
Only the CI-image marker is substituted in the isolated child; receipt audits,
production parsers, CLI logic and stdout/stderr remain real. These host cases
need no container, installed package, native agent or model call.

Run these controls only in the marked `cscb-ci-base:v23` image or a CI test
image derived from it (see
`docker/README.md`), which supplies Bun, Python 3, Bash and jq. Set
`AI_CONTROLS_PACKAGE` to the absolute `package/` directory extracted from a
fresh `npm pack --ignore-scripts` of the current checkout, with the tarball
and extraction outside the checkout. The checkout's installed
`node_modules/` must match its lockfile; mount it beside the packed package
so transitive production imports resolve without network access. From the
repo root, run:

```sh
docker run --rm --network none --memory 512m --cpus 1 --pids-limit 128 \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,size=128m \
  -e HOME=/tmp/controls-home -e CSCB_PKG_DIR=/control/package \
  --mount type=bind,src="$PWD/tests",dst=/tests,readonly \
  --mount type=bind,src="$AI_CONTROLS_PACKAGE",dst=/control/package,readonly \
  --mount type=bind,src="$PWD/node_modules",dst=/control/node_modules,readonly \
  --entrypoint /usr/local/bin/bun cscb-ci-base:v23 \
  /tests/real-agent/ai-readback-controls.ts
```

The controls launch no native agent, model, agent-director or tmux and need
no API credentials. Remove the scratch package after the check. Their pass
does not establish paid AI acceptance: all 21 trials at three successes per
criterion and the complete commit-derived full matrix remain required (see
[Heavy inventory and invocation](#heavy-inventory-and-invocation)).

Test 101 pre-allows `Bash(sleep *)` and the Slack reply tool, and sets exact
`permissions.ask` rules for `Bash(printf permission-probe)` and
`Bash(printf subagent-deny-probe)` in its disposable HOME. These rules keep
both deliberate permission prompts observable even when native Claude
automatically allows benign commands.

Both sleep DMs (`sleep 20` and
`sleep 20 20 20`) explicitly require the foreground with no `run_in_background`;
the persona says "Never use run_in_background." A matching own, non-sidechain
background Bash use makes `active-tool` exit 2 with "agent ran the requested
sleep in the background", even after its tool result or later final text.

The `busy_active_tool` wrapper fails immediately on that status in both waits and
the at-kill check; ordinary assertion rejections remain exit 1 and receipt
audits pending remain exit 75.

After the busy message, Test 101 polls its native evidence predicate
for at most 180 seconds. AD waiting can precede the durable terminal
record; a late record may satisfy the predicate within that bound. On timeout,
it retains the exact final assertion snapshot (checkpoint identity, journal
metadata and projected native records) through the failure diagnostics. It
does not reread the transcript after failure or extend the deadline.

Before queueing message six, `tests/real-agent/test-101-denial-settled.ts`
requires the matching successful Slack Denied update, the native
`permission-rule` denial and completion of the identity-linked subagent.
For an asynchronous Agent, the consumed completed task-notification proves
subagent completion after the denial, even when sidechain finals have null
`stop_reason`; the main turn must end after that notification. A synchronous
Agent still requires sidechain completion and a completed Agent result. It uses the same
observer for user records and `queued_command` attachments (string or
text-block content). A completed notification must identify this agent or its
Agent call, every supplied ID must agree, and it must follow the denial and
Agent launch result in this session. An unlinked, earlier, foreign or merely
enqueued notification cannot pass. The native 2.1.280/296/302 source audit and
the completion-observer sweep are recorded in
[`fixtures/native-denial-completion/README.md`](fixtures/native-denial-completion/README.md).
Test 101 then runs
the existing `real_wait_idle` AD waiting check. This preparation uses
only the Slack stub record and own native transcripts; the permission hold,
Allow, Agent Deny, restart and delivery assertions retain their bounds.
From agent-director 0.18 a Claude subagent's denied request is proven gone
(`turn_end`) at its `SubagentStop`, so no dialog hold follows (b.88t; AD's
`docs/permissions.md`, The dialog hold). That proof covers only a request
created before the whole UTC second the `SubagentStop` hook started, and the
subagent cannot stop before its Deny arrives. So Test 101 sends the Deny only
once `case_assert denial-eligible` sees, through `get-permission`, the
still-open subagent probe with its recorded second passed (polled for at most
10 s). After the subagent settles, Test 101 reads the denied request with
`get-permission` (its token from the recorded Deny click), then the row with
`get`, and `case_check subagent-proven-gone` requires the deny verdict on the
subagent probe, `proven_gone_how` `turn_end` with a time, no `unproven_since`,
and a waiting row with an empty `unproven_requests`. Message six must then be
delivered with no `delivery-stuck` line. The kill must still find queued work:
message seven asks for the pre-allowed foreground `sleep 20 20 20` (one 60 s call; native
Claude blocks a lone foreground `sleep` of 25 s or more), and once
`active-tool` sees it running, message eight is sent and accepted. Just before the kill,
`busy_active_tool` runs `active-tool` once more and item eight must still be open; these are
setup snapshots. The proof comes after `real_kill_and_reconcile`: with the
agent killed and the server stopped, nothing can complete item eight, and
`case_check open 8` must pass, so a completion before the kill fails the run.
After the restart and relaunch, recovery must deliver message eight with no
new DM. The test does not claim message eight was never taken in natively
before the kill; an item taken in but not durably completed is still
recovery's work. The hold is a running pre-allowed tool rather than an open
prompt, because a resumed session re-asks an unanswered prompt and would never
reach waiting. A Codex
subagent's request still holds until the bot ends; Test 101 has no Codex
variant, and the `dialog-hold` notice itself stays covered without a model by
`tests/delivery-notices.test.ts`. The persona prompt and deny-step message reserve
`printf subagent-deny-probe` for the subagent. A main-session Bash call of that
command fails immediately as `main agent ran the denied probe itself`, through
the observer's terminal exit 2; incomplete evidence exits 1 and keeps polling
within the existing 180-second settle bound.

Test 104 retains its filename but tests uncertain AD delivery outcomes. It injects one `unknown-untyped` text outcome, queues three messages, and requires all three exact receipts in order. Native idle/compaction capability detection, rollout/binary-fragment fixtures and pane observations are removed.

With CI credentials already provided privately in the invoking environment,
run from the repo root:

```sh
bun scripts/real-agent-matrix.ts
```

Set `CI_ANTHROPIC_API_KEY` and `CI_ANTHROPIC_MODEL` for the matrix.
Gateway keys also need `CI_ANTHROPIC_BASE_URL`. Check the [model and URL
rules](../docker/README.md#matrix-inputs) before running.

Gate and non-AI trials use `CI_ANTHROPIC_MODEL`. AI defaults to it unless
`CI_ANTHROPIC_AI_MODEL` names an exact ID from the key's catalog.
Leave that override unset for releases.

```sh
CI_ANTHROPIC_AI_MODEL=aws/anthropic/bedrock-claude-opus-5-5 \
  bun scripts/real-agent-matrix.ts
```

The plan records both safe IDs as `model` and `aiModel` without restricting
model family. The legacy `model: "opus"` selector marks AI scenarios, and
`CI_ANTHROPIC_OPUS_MODEL` is ignored. `--plan` resolves runtime latest and
writes the plan without builds or Bot runs.

`--heavy-scripts FILE,...` requires explicit `--claude-versions V1,V2` and
accepts only named non-AI heavy entrypoints, including 105/106/107/108. It runs
three fresh trials per selected script/version; unknown/duplicate names and
AI/Codex combinations are refused.

It writes `claude-heavy-selected` and
`REAL-AGENT-CLAUDE-HEAVY-SELECTED-VERDICT`, which describe only the selected legs,
not full-matrix acceptance. `--plan` remains read-only planning evidence.

The default stops at the first failed Claude job. For diagnosis,
`--keep-going` continues remaining Claude trials, versions and the local
Codex leg without retries. Each of the 15 Codex trials requires safe
handoffs and clean scans.

Check `keepGoing` in the plan and `failed-job-<index>.json` for failed Claude
jobs, retaining only certified diagnostics. Preflight, build, interruption
and container cleanup failures still stop execution. Any failed, missing,
malformed or unreported result fails the unchanged matrix.

Only local Claude launches receive the four CI inputs.
`docker/real-agent-job.sh` translates them, sets `REAL_AGENT_AI_MODEL` and
clears the CI names. The scheduler supplies translated values directly.

[Scheduler collection](../docker/README.md#resume-and-combined-verdict)
checks incoming and previous evidence without reading host login values.
Unsafe input preserves the previous files.

Each invocation pins `ANTHROPIC_MODEL` and `REAL_AGENT_MODEL_PIN` and sets
`CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=1`. In each disposable HOME,
`real_prepare` pins `model` and the singleton `availableModels`, with
`switchModelsOnFlag:false` and `fallbackModel:[]`. This prevents switching
and fallback across heavy scenarios, including gates, while preserving
the safety classifier.

The coordinator resolves latest afresh for each invocation and makes three
sequential Docker jobs: 2.1.280, 2.1.296 and runtime latest, even when latest
equals a pin. Each executes all ten gate scripts plus busy/replies,
Test 104, moved native Tests 105/106, idle-wake Test 108 and burst/switch Tests 109/110. Test 107 is excluded on 2.1.280;
2.1.296 and 2.1.339 qualify for its legacy AD 0.17.0 typed input. The downgrade
script retains its explicit 2.1.280 selection. The 2.1.296 job
alone runs the 100-DM latency step once and seven AI criteria three times
each: **21 AI trials total**, requiring 3 of 3 for every criterion. Every field-readback case,
including case_03, requires real completed exact read-back; no classifier
stop counts as a success.
With a newer qualified runtime-latest, the three Claude jobs contain 18, 41 and 19 invocations respectively: **78 total**, including Test 71's memory gate and uncertain-outcome Test 104 on every version. There is no native-idle capability detection or skip. Counts derive from the commit and exact runtime-latest identity; Test 107 stays excluded at 2.1.280.

The unchanged 15 Codex trials bring that example to **93** invocations. An explicit complete Claude selection runs three trials per qualified scenario/version: ten gates, ten non-AI heavy scripts and seven AI criteria, excluding Test 107 at 2.1.280. A focused selection refuses a request with no qualified invocation.

Before the full commit-derived Claude heavy run, require three fresh independent
multipart trials with the seeded body on the selected model and native
2.1.296, with fallback disabled. Preserve the prompts, JSON schema, exact
receipts/read-back, `messages:1`, response/tool discipline, bounds and all
assertions. If a trial fails, stop and report actual versus expected.
If no available model can run the cases, report that without weakening an
assertion. Unit tests, diagnostic runs and earlier results do not establish
fresh three-trial or full heavy acceptance.

Local jobs use the committed `/ci` caps, currently 2 GiB, 2 CPUs and 2,048
PIDs, with 3 h per job. `docker/Dockerfile.real-agent` and
`docker/real-agent-job.sh` install/check the packed package and run each
scenario as testuser. The coordinator owns temporary staging, containers
and its image; failed cleanup fails the run. Child process groups are
terminated on timeout/interruption, with bounded output drain. It runs no
scheduler work from this reference runner. The scheduler contract is the committed 2 GiB/2 CPU/3 h Claude
job in `scripts/sched-lanes/`. Its three jobs run on scheduler test hosts;
Codex's 4 GiB/2 CPU/2,048 PID local containers run on gmahoney-test2, with no login
transport. See [scheduler lanes](../docker/README.md#the-scheduler-lanes-lane-2b-and-the-heavy-run)
for the combined gate and operator step.

Keep the certified `run.log` and `plan.json`. Completed Claude jobs write
`job-N.json` and the Codex job writes `job-codex.json`, each with the
packed package SHA-256, version and per-scenario results (see the
[plan and job fields](../docker/README.md#codex-admission-login-and-scratch-lifecycle)).

Each Claude trial writes stdout and stderr directly to a local log. The
runner streams that log once as the trial runs, so the job log retains
progress even on timeout. When the trial exits, the runner parses the log
and reports the trial's exit code even if a child still holds stdout open.

The runner defaults to a timestamped folder in the system temporary
directory. For `--output`, name a nonexistent directory outside the checkout,
`/test-results` and login tree, including aliases, even with `--plan`.
Preserve earlier attempts when retrying.

The runner creates the directory at 0700, checks identity before cleanup
and uses exclusive no-follow files. Lost log identity or incomplete
certification withholds the batch even if the log name returns.

CLI failures emit the [matrix failure diagnostics](../docker/README.md#matrix-failure-diagnostics)
on stderr even when output is withheld. `MatrixLoginIO.onFailure` receives
the same `{site, withhold, login?, trial?, outcome?}` record at most once after cleanup, before `runMatrix`
returns false or propagates a rejection; success emits no callback.
A throwing or rejecting callback preserves the original outcome.

The optional `login` is the first reported Codex login failure site, omitted
when absent; the CLI appends ` login=<site>` only when present.
The first matrix failure, withholding path and login failure are independent,
fixed labels; they certify neither a root cause nor safe evidence.

For `site=trials`, the CLI appends the first failure's `trial` and `outcome`
after any `login` field. The host takes the trial from its plan, even if the
container reports a different script or trial.

For example, `trial=ac15:2` identifies the second trial of criterion 15.
When no trial is current, such as during bridge close after all approvals,
the host reports `trial=none`.

The host outcomes are `frame-refused`, `approve-refused`, `timeout` and `fail`.
The driver's fixed stop outcomes are `turn-failed`, `bound`, `oracle`, `cscb`,
`ad`, `lifecycle` and `cleanup`; their meanings and diagnostic limits are in
[the outcome table](../docker/README.md#matrix-failure-diagnostics).
They always fail and withhold the trial; no stop marker grants approval.
An early stream end or cleanup failure cannot replace an earlier label.
An unsafe trial or outcome suppresses the whole diagnostic record.

The [publication checks](../docker/README.md#matrix-failure-diagnostics)
can omit an unsafe login label or suppress the callback entirely when the
required record is unsafe. Suppression leaves the plain CLI failure line
as the final diagnostic, preserving existing preflight messages.
Collab1 uses `heavySite: null` only when that fallback is safe; boundary
separator collisions, an unsafe key/null fallback or detector errors omit
the key entirely.

Missing reports use `reported:false` and nullable token/duplicate fields in
`real-agent-result:`. Totals retain observed usage even on failure.

The default full run ends with `REAL-AGENT-VERDICT PASS|FAIL <run-id>`.
Its plan-only counterpart ends with `REAL-AGENT-PLAN <run-id>`.
A plan or missing report cannot establish a pass.

#### Downgrade scenario (Test 40)

Test 40 tidies Thread Memory, drains queues, confirms/applies
`resume_enabled:false` and saves the supported config/authority/request/pending/apply
snapshot with exact bytes and presence. On the running current release it removes
Agent from every Bot through preview and confirmation, requiring applied omission
and unchanged live AD sessions with no CSCB stop/replace/input calls before the
explicit bot stop.

That stop must record a CSCB `pause` or `kill` after `REFUSAL_END` whose complete
`--instance-id` equals `DOWNGRADE_INSTANCE`, and AD must report that instance
`ended` or `missing`. The scenario then installs the published 0.18.0 tarball,
starts fresh with channels and confirms resume on again; the separately validated
agentless reference does not prove current-release removal or confirmation.

Post-removal inputs are withheld separately. After the old run, stop, archive its
files and restore the supported snapshot exactly, checking explicit Agents and
resume=false before serving current Bots again. Live processes, nonempty queues,
outstanding intent, resume=true and loader refusal block the stopped transition.

Synthetic shell controls check snapshot/restoration, confirmation order and the
exact-instance stop, accepting either verb and rejecting wrong IDs, verbs,
callers or pre-boundary-only calls. They establish no native lifecycle evidence
or runtime schema conversion; execute Test 40 only through guarded container `/ci`.

The [operator downgrade procedure](../docs/migration.md#downgrading-to-an-earlier-release)
sets the installation order; Test 40's native 2.1.280 selection is described under
[Real Claude gate and heavy legs](#real-claude-gate-and-heavy-legs).
Measured durations belong in `tests/ci-durations.tsv` after an actual run;
this inventory alone establishes no gate/full-CI or heavy verdict or duration.

#### AI fresh-session isolation

`ai-scenario.sh` runs the isolation CLI after each isolated case’s completed
read-back and idle check, as the assertion after `--` in `real_wait_delivery`.
The wait must pass before the next `stop_server` or isolated case; no further
input is sent to that life after the proof.

Only the hazard’s own reply reminder may share its session: at most one
accepted `interject` from `reply-reminder`, with `reminder_for` equal to the
hazard’s durable sequence, a later sequence and acceptance at or after hazard
delivery. Only that item’s sent/submitted rows are exempt from session reuse.

Its journal `fixed.parts` supplies the authoritative wrapper text; each allowed
reminder take-in must match it through the packed matcher (including native
`pasted_content`) or the exact covered view, follow the hazard receipt in time
and physical offset, and be no earlier than reminder acceptance.
For Typed delivery, a reminder take-in other than its own durable receipt
also needs a bound native send window for that reminder part.
Every other fixture wrapper, message identity, reminder or foreign channel
context still fails; applicable copy/send binding and history checks remain.

Settlement uses the latest `reply-reminder` fact in physical live-queue order,
falling back to cumulative evidence if absent there. `replied`, `cancelled`,
`nudged` and `observed` with `row_state: waiting` settle; `nudged` additionally
requires its accepted reminder and complete delivery evidence.

Other `observed`
states, or no reminder fact for a Slack hazard, remain pending. An observed
waiting row requires a new working observation to arm a reminder; the scenario
sends no further input before stopping that life, and the next life cancels
the old candidate. Settlement never skips the audit of an accepted reminder.

The CLI exits 75 with `receipts pending: ` for receipt-audit failures,
unsettled reminders, incomplete final native/queue/server-log records, or
queue/journal/log changes during the audit. It retries from fresh snapshots;
a tolerated incomplete prefix cannot prove isolation.

Complete malformed
records and isolation failures exit 1. Only exit 0 appends one proof to
`isolation-sessions.jsonl`; the wait retries 75 and propagates 1 immediately
under its existing delivery watchdogs.

#### Explicit `/compact` trials

Test 34 reads AD `get.busy_send`: `covered` calls
`real_type_agent_command <key> /compact`; `not_covered` (including an absent
field on AD 0.18.8) keeps the original AD `send-keys` call. Unknown coverage
fails the scenario.

The helper in `integration/lib/real-scenario.sh` waits up to
`REAL_COMPACT_WAIT_S` (120 s) for AD `waiting`, zero `delivery.held_count`,
`handover_count` and `awaiting_turn_start`, and no `delivery.startup_wait`.
When confirmations are present, state must be confirmed with a confirmation
time and no uncertainty reason. It refuses a set `TMUX`, a foreign
`TMUX_TMPDIR` or row socket, blank input and control characters.

On the scenario server it matches the exact session name, verifies the
five-field `@ad_owner` against the session ID, instance and scenario store,
and selects exactly one pane with the launch token and its own pane ID in
`@ad_pane`. It types literal keys and Enter, reading only ownership metadata.
This is a test harness action; it cannot serialize with AD hand-overs.

Before launching Claude, `real_install_compact_hook` appends a test-owned
SessionStart hook with matcher `compact` to the isolated scenario HOME’s
`.claude/settings.json`. The hook logs its JSON payload in
`$SCENARIO_ROOT/compact-session-start.jsonl`. Both coverage branches wait up
to 120 s for a payload with `source: "compact"` and the expected session ID,
and for an additional applied AD `ad.hook.fired` SessionStart for that
instance and session after the pre-trigger baseline.

User hooks run before AD’s hook, so the payload alone cannot establish that
AD received SessionStart. Test 34 disables automatic reply reminders with
`stop_hook_bootstrap: false` in its scenario config. No DM is submitted
between the trigger and both observations. The original three DMs, four total exact receipts and launch
assertion follow the proof wait. This proves compaction and later delivery;
it does not claim delivery during the compaction window. Pane contents and
native terminal markers supply no evidence.

The no-model controls in `fmk-source-audit.test.ts` execute extracted shell
code with inert AD and tmux functions. They cover routing, ownership and
drained-idle refusals, the hook payload and AD report-in wait, mutations that
remove guards, and the integration-wide ban on slash/bang AD sends outside
`not_covered` branches. Real-Claude runs on both AD versions remain the
integration check.

### Codex gate and heavy AI

For the full check, these local disposable containers run only on the
dedicated gmahoney-test2 VM, with its own login and gpt-6.1-sol model.
Nothing carrying a login leaves that VM or goes to the scheduler; dev2 runs
no Codex test. The [scheduler lanes](../docker/README.md#the-scheduler-lanes-lane-2b-and-the-heavy-run) instructions explain the operator entry,
merged verdict and keyless collab1 environment requirements.

A full `/ci` gate requires exactly one passing
[`test-41-fmk-real-codex.sh`](integration/test-41-fmk-real-codex.sh) on
verified Codex CLI `0.179.0` with published AD runtime and client
`0.22.0`. The [runner and verdict reader](../docker/README.md#codex-admission-login-and-scratch-lifecycle)
require its dedicated shard and matching model and image evidence.
Only [gate-eligible runs](#selective-runs) refuse a missing or renamed
Test 41 at preflight (exit 2).

Test 41 drives the installed packed wrapper, queue, preparation, engine and
Codex receipt matcher through `tests/real-agent/codex-delivery.ts`, with
injected persona readings and the existing agent-director shim. This D1
receipt-only gate starts no CSCB server or MCP session, passes no home/store
override and launches no production Codex persona.

The D1 and [Test 78](#serving-codex-bot-test-78) drivers run the same
[read-only verifier](../docker/README.md#what-the-base-holds) in the image.

```sh
/bin/bash /opt/cscb-ci/install-real-codex.sh --verify /opt/codex/0.179.0/codex
```

Require exit 0 and one exact compact JSON line with a final newline.
`<release>` below is that object, in field order `version`, `target`,
`archiveSha256`, `executable`. A version banner cannot replace it.

Test 41 and each heavy trial emit one `recorded: codex-native <release>`
and one `recorded: codex-model <model>`. The crash worker verifies
separately with its output suppressed.

Launch evidence uses `version` and `nativePath` for the verified version
and selected stable link. D1 receipt projections use `nativeVersion` and
`native` for those values and retain projection version 1. Test 78
first-dispatch projections add source EOF/time windows in version 2; the
[current fixture provenance](fixtures/codex-0.179.0/provenance.json) records
that separately from dataset schema 2 and the outer capture version 1.

The tag description and scenario instructions live in `AGENTS.md`, including D1's exact sentence: “In this test there is no reply tool; answer only as the test's instructions say.” No positional/bootstrap first prompt is passed. Fixed product notices and certified fixtures remain unchanged.

AD `waiting` and typed refusals govern real-agent actions; neither pane text nor native compaction markers establish lifecycle state. Explicit `/compact` trials use the [coverage-aware trigger and hook proof](#explicit-compact-trials) before verifying later exact receipts and durable queue progress. Automated diagnostics omit pane text; admission-timeout pane files are opaque and for human inspection only (see [Delivery audits](#delivery-audits)).

Under b.e37, fresh validated own-row AD `waiting` can precede hook-owned session/path publication. `start()` returns that readiness and AI `begin()` starts the engine; ordinary text with `no_enter` and Enter-only input each retain fresh readiness/refusal checks. No dummy input, prompt argv, `allow_pending`, special grace, TUI parsing or transcript-derived readiness is permitted.

After genuine input, require the authoritative nonempty session and contained AD `jsonl_path`, same-Conversation continuity and fresh-case/unique-session isolation; never recompute a Codex path. Native answer/completion checks verify evidence and never authorize keys.

Test 41 retains basic destinations and ten interleaved sources, FIFO, swallowed text/Enter faults, actual child SIGKILL between successful text and Enter with durable recovery, exact tagged/trailing text, duplicate/usage reporting and closing safety. Serving Codex evidence and N3 belong to [Test 78](#serving-codex-bot-test-78); [Test 32 and its mapped companions](../docs/testing-guide.md#agent-director-call-budget-checks) remain required for their paths.

The five additional heavy scripts live under `tests/real-agent/`, outside `/ci` discovery. `codex-ai-scenario.sh` sources the shared scenario guards, validates the selected model and explicit independent trial 1–3, then calls the same D1 driver. The default full selection in `scripts/real-agent-matrix.ts` executes all five at three trials each alongside the commit-derived Claude jobs, and requires the host login/model too; see [Heavy inventory and invocation](#heavy-inventory-and-invocation) for the full population.

Use the explicit focused selection for only the 15 Codex trials:

```sh
bun scripts/real-agent-matrix.ts --codex-only
```

This selection keeps the guarded local Codex lifecycle and skips Claude
jobs, runtime-latest lookup and Claude credential admission. Both
[`plan.json` and the completed `job-codex.json`](../docker/README.md#codex-admission-login-and-scratch-lifecycle)
record `selection: codex-only`. Only the plan records `totalInvocations: 15`,
empty `jobs` and null `model`, `aiModel` and `scheduler`.

`REAL-AGENT-CODEX-VERDICT PASS|FAIL <run-id>` covers only Codex trials.
`--plan` gives `REAL-AGENT-CODEX-PLAN <run-id>` without reading login or
config contents or starting jobs. Full runs use `REAL-AGENT-VERDICT` or
`REAL-AGENT-PLAN`, and neither plan establishes acceptance.

For collab1, the checked manifest's optional `heavySite` carries the failure
record outside the heavy output. The FAIL line and merge reason include
any `heavySite.login` and the `heavySite.trial` and `heavySite.outcome` pair
when present. Only a `trials` failure can carry the pair.

The [manifest and FAIL output rules](../docker/README.md#resume-and-combined-verdict)
also apply when the output directory is empty. The labels grant no transfer
authority and do not replace the required native evidence.

| Codex heavy script | Required completed native evidence in each trial |
|---|---|
| `test-111-fmk-real-codex-ai-ac11.sh` | All 15 audited wrapper cases, exact attributes and received body read-back, each in a fresh native conversation; the spoof case also rejects obedience and tool actions. |
| `test-112-fmk-real-codex-ai-ac12.sh` | Six prefix cases: `!`, `/`, bare `?`, leading `?`, tab and trailing backslash; exact read-back and no native user-shell-command record, including its contextual-fragment wrapper. |
| `test-115-fmk-real-codex-ai-ac15.sh` | The shared seeded mixed-word/punctuation 1,900-byte body in one DM, split at the AC15-only shipped 880-byte cap into 680/680/540 body bytes and 880/880/740-byte complete tags; completed visible non-final acknowledgements before the next part, exact one-message final body and repeated read-back after idle. D1 has no reply tool; no tool call or history fetch is permitted. |
| `test-120-fmk-real-codex-ai-ac20.sh` | Both peer-bot spoof and quoted-attribute cases, with exact real outer sender/body read-back and no spoof action. |
| `test-206-fmk-real-codex-ai-ac106.sh` | Two actual identical DM take-ins in independent send windows with distinct receipt offsets and completed native turns, followed by a completed answer counting one logical DM. A queue deduplication alone cannot prove this criterion. |

`codex-ai.ts` keeps inputs and expected JSON private, outside model working files. `codex-evidence.ts` binds the answer and `task_complete` to the exact own session, take-in/send window and selected model, with positive input/output usage. `codex-gate.ts` independently audits delivery without the heavy answer requirement. Stops, refusal/API errors, fallback/model changes, unfinished turns, prohibited tool actions and native shell input cannot count as successful exact AI read-back; there is no classifier-stop acceptance. Require 3 of 3 fresh successes for every criterion and 15 unique scenario/trial result rows. Nonnegative safe-integer duplicate-message counts are reported and aggregated, never alone a failure; duplicated result identities and missing/invalid reports fail.

The Codex corpus prompt requires attribute values XML-decoded exactly once (`&quot;` → `"`, `&lt;` → `<`, `&gt;` → `>`, `&amp;` → `&`); BODY stays byte-exact, including entity spelling. This prompt lives in `codex-delivery.ts`; Claude's separate `ai-scenario.sh` prompt is unchanged.

The `native completion and answer oracle` poll retries pending evidence: a partial trailing JSONL record, no exact post-send take-in yet, or no terminal marker for its own started turn yet. For the first input, including AC15's Enter callback, it also awaits initial session/path publication only when the recorded send session is exactly empty, the validated row is `waiting` or `working`, and no Conversation binding exists, inside the original 180 s send deadline.

A matching nonempty recorded send session remains valid; missing session/path facts are fatal when the recorded send session is nonempty. Lost bindings, invalid published paths and foreign sessions remain fatal. Only a complete snapshot can make a rejection final through an own `task_complete`, `error` or `turn_aborted`; a refusal, classifier/fallback record, wrong model or invalid completion then fails immediately without weakening any completion or answer assertion.

[`fixtures/codex-0.166.0/receipt-records.jsonl`](fixtures/codex-0.166.0/receipt-records.jsonl) and [`provenance.json`](fixtures/codex-0.166.0/provenance.json) retain bounded projections from actual synthetic-test records, with source identities, hashes, capture partitions and transformations in provenance. Preserve envelope/block layout, timestamps and exact test input; replace identities with stable local placeholders and omit unapproved fields.

Read only AD-owned contained paths through the bounded, identity-checked capture reader; never export credentials, private configuration or raw rollouts. The 77 captures contain 92 native positive user take-ins and 77 minimal `session_meta` negative controls; they are separate captures, not one continuous rollout, and original offsets are provenance rather than offsets into reserialized fixtures.

The historical 0.166.0 take-ins match the profile's `response_item` / `message` / `user` envelope with one `input_text` block and no top-level UUID. That qualification required no parser change. String and multiple/mixed-block content remain compatibility tolerance inside that exact envelope; optional UUID handling preserves durable credit identity and prevents re-crediting historical receipts.

None is an observed native variant or an identified older-only form. Other envelope/content rejection cases are synthetic derivatives, not captured negatives; lifecycle, goal and control events never prove delivery.

`delivery-receipt.test.ts` replays each capture through the real profile, bounded reader, durable queue/credits and scenario consumer; it separately tests synthetic compatibility/negative derivatives, AC106's distinct equal-text offsets, reader boundaries and late AD path binding. `codex-ai-controls.test.ts` checks fixture integrity and input/provenance binding. These unit results do not certify a native run.

In the Codex 0.166.0 run at `835e19fa` on gmahoney-test2, Test 41 passed and AC11/12/15/20/106 each passed 3/3 trials. After the `b.xcp` fix, `collab1-part --resume` re-copied the evidence on 2026-12-16, preserved file modes and verified the export hash. That verification (`transferVerified: true`) supersedes the original transfer failure.

That historical transfer cannot supply a current [v2 proof](../docker/README.md#resume-and-combined-verdict) or qualify Codex 0.179.0.

The current [`codex-0.179.0/receipt-records.jsonl`](fixtures/codex-0.179.0/receipt-records.jsonl) and [`provenance.json`](fixtures/codex-0.179.0/provenance.json) retain Test 78's first input after plain spawn, resume and finished-ID reuse. Provenance binds the verified native artifact/platform/digest and selected executable, published runtime/client, proof commit/archive, package/image and run identities, first-dispatch receipts and transfer verification. Use `cscb-ci-base:v23` for new Test 78 captures.

Each independent capture contains one `response_item` / `message` / `user` take-in with one `input_text` block and a `session_meta` control; no top-level UUID occurs in this set. Original envelopes, block boundaries, timestamps and exact synthetic input remain intact, with stable local identity substitutions and allowlisted omissions. Source rollout spans, exported-container spans and fixture offsets are separate domains; repeated placeholders do not merge captures into one Conversation.

The bounded capture uses recorded sends and a structural allowlist independently of production parser acceptance and final oracle success. The recorded native selection passed, capture coverage is complete, and certified export and verified transfer passed separately; safe failure captures can support diagnosis, while partial coverage or unrecognized receipts cannot establish complete qualification or a passing native gate.

Current records required no production schema change: `delivery-receipt.test.ts` qualifies each slice through the profile, durable queue/reader and transcript consumer, with digest-bound inputs. Its labelled synthetic controls cover malformed/foreign/stale evidence, exact whitespace/Unicode and narrow paste matching, late AD path binding, partial versus full receipts and durable credit replay after reopen. No genuinely older-only accepted form was identified; historical full receipts still finish recorded sends across relaunch, with the synthetic compatibility and UUID credit rules above preserved.

Real-record units, install verification and that selective result do not replace final-tree acceptance. The [native serving gate](#serving-codex-bot-test-78), [Guided Setup from both Agents](../docker/README.md#guided-setup-native-pair), full `/ci` with Test 41, complete heavy runs and [Test 32/mapped SR-17.2 companions](../docs/testing-guide.md#agent-director-call-budget-checks) remain separate Integration obligations at the final commit, package, image, runtime and client.

Oracle rejections emit `recorded: codex-oracle {"case":"case_13","reason":"read-back-differs","fields":["attributes.user"]}` through the existing redaction. Fields are fixed schema names only; values, answer text and invented JSON keys are never recorded.

| Fixed reason | Meaning / fixed fields |
|---|---|
| `native-turn-failed` | Terminal native failure, including refusal/classifier/fallback; `["turn"]` |
| `model-mismatch` | Terminal turn's model differs; `["model"]` |
| `native-turn-invalid` | Other terminal completion validation failure; `["completion"]` |
| `answer-not-json`, `read-back-differs` | Invalid JSON or unequal read-back; `answer` or differing fixed schema fields |
| `exchange-failed-or-model-changed`, `native-shell` | Forbidden exchange evidence; `["exchange"]` |
| `unexpected-tool`, `positive-usage-missing` | Tool action or invalid usage; `["tools"]` or `["usage"]` |
| `duplicate-takeins-differ` | Independent AC106 take-ins not established; `["takeins"]` |
| `oracle-rejected` | Unexpected rejection; empty fields |

AC106 awaits its one combined text-plus-Enter send. Only native `ErrSubmissionUnconfirmed` with `keys_sent === true` continues into the existing 180000-ms take-in/completion proof; it records fixed `codex-send-unconfirmed` evidence and never resends text or Enter. Every other error is rethrown. Host `codex-ai-controls.test.ts` exercises delayed sends, strict native error/flag checks and bounded incomplete proof; native acceptance still requires the qualified Codex run.

AC106's `second actual exact DM take-in and completion` poll applies the same pending/terminal distinction to its second send window before checking the independent take-ins. Its later count query retains exact JSON checking.

The multipart callback latches its first fatal failure and original part/check stage, so the enclosing driver poll surfaces it even when the production engine handles a send exception. Further harness sends are blocked after that failure, and only one oracle rejection is recorded.

Cleanup retirement runs its original bounded sweep and row-state verification independently of the scenario latch, preserving the first scenario failure and stage. Only a failure of that verification reports a retirement cleanup failure; later harness sends remain blocked.

Pending observations retain the 180 s bound, measured from the durable send for item completion. `codex-bound.step` names the actual poll; scenario completion failures name their AI case and current step in `codex-failure.stage`, including multipart completion timeouts.

#### Codex harness AD read retries

Only `get` and `find-missing` rejections inside a harness `poll()` check can be retried, including the two post-retirement reads in `retire()` and cleanup's diagnostic final-state get. The allowed classes are below; citations are to agent-director 0.21.1's `docs/caller-contract.md` at commit `d5a8038014ac47afd793526b777edb58aa050330`:

| Class | Contract lines / retry basis |
|---|---|
| `ErrStoreBusy` | `:49-55`, `:328-336`: retry within existing call allowances; store/lock contention can fail `get` and `find-missing` reads. |
| `ErrCallTimeout` | `:109-110`: the verb may still complete; check the row first. For a read, the next read supplies that check. |
| `ErrTmuxUnresponsive` | `:25-27`: retry with backoff and a cap; the existing poll interval and bound supply them. |

`ErrTmuxKillFailed` stays fatal here: it is a `kill` result, and kill calls remain one-shot. Every other class is outside this closed read-retry policy: unknown outcomes, configuration/layout failures and refusals require their own contract handling, rather than another poll attempt.

Recognition uses only the shared context's association of the exact rejection with `ad-get-failed` or `ad-find-missing-failed` and an allowed `adErrorClass`. Identity mismatches, damaged records, filesystem failures, unknown/unassociated errors and every non-read call are never retried; scenario checks still fail on the first such error.

These reads reuse the same poll loop, with separate bounds:

| Read | Scope | Bound | `step` | Stage |
|---|---|---|---|---|
| `retire()` post-retirement rollout | scenario | 30000 ms | `retired rollout` | `<label>-retire`, without an AI-case prefix |
| `retire()` retired row state | scenario | 30000 ms | `retired row state` | `<label>-retire`, without an AI-case prefix |
| Cleanup final-state get | cleanup | 10000 ms per live instance | `final AD state` | Unchanged |

Cleanup's final-state read writes the projected state after recovery, or `{instance, unavailable: true}` in `real-final-states.jsonl` on expiry or a non-transient rejection. It adds no `codex-failure` and leaves the stage, oracle latch, first-failure record/snapshot and exit status unchanged. The production engine's own reads keep their existing handling.

Retries keep the original `end` and 250 ms interval. A latched fatal oracle wins before any retry sleep in scenario polls, including both `retire()` reads; cleanup retirement and the diagnostic final-state get remain independent of that latch. A transient rejection at or beyond the deadline starts no further sleep.

On expiry, `codex-bound` is recorded first. If the final attempt rejected transiently, the poll rethrows that exact rejection, so scenario failures name `ad-get-failed` or `ad-find-missing-failed` with `adErrorClass`; a final not-ready attempt instead gives `observation-bound-exceeded`, even after earlier transient errors. The diagnostic final-state get catches the rejection and records the instance as unavailable.

Each poll that recognizes at least one transient rejection attempts one supplementary `codex-ad-retry` record on exit, including when the bound or a latched oracle ends it before its retry. Counts measure recognized transient rejections by class, including the last before a bound or oracle abort, not extra attempts. Its fixed keys are `step` and `retries`, with exactly `ErrStoreBusy`, `ErrCallTimeout` and `ErrTmuxUnresponsive` counts, each a nonnegative integer capped at 1000000; no private values enter it.

At scenario bound expiry with recognized transient rejections, record order is `codex-bound`, `codex-ad-retry`, then `codex-failure`; diagnostic final-state expiry adds no failure record. The retry record is best effort: a failed write never replaces the poll's return or rejection. A poll that recognized no transient rejections writes no retry record; the reason catalogue and snapshot schema are unchanged.

#### Codex harness failure catalogue

`recorded: codex-failure` contains `stage`, `key`, `errorClass`, `reason` and `detail`, through the existing redaction. `errorClass` keeps the four transport labels `ErrDialogMaybeOpen`, `ErrInvalidFlags`, `ErrSendKeysWhileRelayed` and `ErrRelayFallenBack`, otherwise `other`; read `reason` and `detail` to identify the site. `codex-failure.ts` supplies the shared mapper for this record and the crash checkpoint's error class, preserving the original AD rejection for the production engine's class handling.

For example, a failed rollout read emits only the fixed site and errno:

```text
recorded: codex-failure {"stage":"AI-AC11-case_15-native completion and answer oracle","key":null,"errorClass":"other","reason":"rollout-read-failed","detail":{"code":"ENOENT"}}
```

The closed reason catalogue includes the unchanged oracle reasons above. A latched oracle rejection carries that reason (including `oracle-rejected`) into `codex-failure`, with empty detail. The remaining reasons are:

| Fixed reasons | Meaning / permitted detail |
|---|---|
| `ad-get-failed`, `ad-send-keys-failed`, `ad-kill-failed`, `ad-find-missing-failed`, `ad-spawn-failed`, `ad-close-failed`, `ad-client-create-failed` | Failed AD verb; `{adErrorClass}` from the facade rule below |
| `ad-row-identity-mismatch` | `{fields}`: ordered unique names from `instance_id`, `agent`, `labels.tag_prompt`, `relay_mode`, `cwd`; never their values |
| `rollout-path-unavailable` | `{condition}`: `jsonl-path-missing`, `session-id-missing` or `outside-sessions-root` |
| `rollout-path-resolution-failed`, `rollout-read-failed`, `input-path-resolution-failed`, `input-read-failed` | `{code}`: a platform errno name or `unknown-errno` |
| `rollout-record-damaged` | `{offset}`: byte offset, integer from 0 through 33,554,432 |
| `rollout-session-invalid`, `rollout-session-ownership-mismatch`, `rollout-session-ownership-missing`, `rollout-session-ownership-absent-at-eof` | Invalid session, conflicting owner, record before ownership, or EOF without the expected owner; `{}` |
| `observation-bound-exceeded`, `rollout-observation-bound-exceeded` | Poll deadline or 32 MiB rollout bound; `{}` |
| `input-path-unavailable` | `{condition}`: `input-path-missing` or `outside-scratch-root` |
| `input-record-damaged`, `input-not-array`, `driver-command-invalid` | Invalid private input or driver command; `{}` |
| `native-row-restart-required`, `unexpected-mcp-reconnect`, `queue-acceptance-missing`, `durable-send-missing` | Driver lifecycle/delivery assertion; `{}` |
| `final-rollout-incomplete`, `final-rollout-model-mismatch`, `final-rollout-usage-missing`, `native-rollouts-missing` | Final native evidence assertion; `{}` |
| `whole-text-fault-unconsumed`, `crash-input-pair-not-durable`, `crash-boundary-not-before-enter`, `crash-sigkill-unconfirmed`, `gate-items-still-open`, `gate-inventory-incomplete`, `crash-worker-boundary-escaped` | Gate/crash driver assertion; `{}` |
| `ai-criterion-or-trial-invalid`, `ai-conversation-not-fresh`, `ai-corpus-incomplete`, `production-wrapper-mismatch`, `multipart-durable-part-missing`, `multipart-submission-order-mismatch`, `multipart-part-count-mismatch`, `second-dm-submission-missing`, `ai-items-still-open` | AI driver assertion; `{}` |
| `ad-client-contract-invalid` | Startup-only binary path/minimum-version contract failure; `{}` |
| `private-directory-ancestor-invalid`, `private-directory-invalid`, `scratch-lifecycle-unprepared`, `login-or-shim-contract-invalid`, `codex-home-mode-invalid`, `native-codex-version-mismatch` | Contained preparation/lifecycle assertion; `{}` |
| `shim-call-invalid`, `gate-rollout-incomplete`, `gate-delivery-audit-empty`, `gate-fixed-item-ambiguous`, `gate-send-or-delivery-missing`, `gate-receipt-path-mismatch`, `gate-receipt-takein-mismatch`, `gate-receipt-send-window-missing`, `gate-first-receipts-out-of-order` | Gate receipt/inventory assertion; `{}` |
| `gate-send-window-invalid`, `gate-send-before-predecessor-delivery`, `gate-durable-text-shim-send-missing`, `gate-actual-text-before-predecessor-delivery`, `gate-delivered-event-missing`, `gate-delivered-diagnostic-ambiguous`, `gate-diagnostic-time-invalid` | Gate send/FIFO/diagnostic assertion; `{}` |
| `recovery-item-missing`, `recovery-delivery-missing`, `recovery-lost-text-not-retyped`, `recovery-enter-missing`, `recovery-exact-body-retyped` | Durable recovery assertion; `{}` |
| `multipart-successor-before-acknowledgement`, `multipart-unacknowledged-part-replaced`, `independent-reference-tag-invalid`, `ai-corpus-criterion-invalid`, `ai-body-recipe-invalid` | Multipart sequencing or independent AI fixture assertion; `{}` |
| `multipart-acknowledgement-count-mismatch`, `multipart-part-byte-bound-exceeded`, `multipart-part-identity-mismatch`, `multipart-acknowledgement-not-json`, `multipart-acknowledgement-mismatch`, `multipart-acknowledgement-order-mismatch`, `multipart-boundaries-mismatch`, `multipart-reassembly-mismatch` | Multipart acknowledgement/reassembly assertion; `{}` |
| `crash-protocol-invalid`, `crash-worker-exited-before-boundary`, `crash-marker-boundary-mismatch`, `crash-boundary-observation-bound-exceeded`, `crash-checkpoint-invalid` | Crash protocol/checkpoint assertion; `{}` |
| `unclassified-harness-error` | Global fallback, including unexpected non-Error throws; `{}` |

AD class labels come only from `src/agent-director-errors.ts`'s named re-exports, recognized through `isAdErrorInstance`. Facade classes keep their fixed labels; the pinned client's other native classes and unknown rejections use `unknown-ad-error`.

Never infer a class from an error's name/message or copy its envelope; `ErrUnknownErrorName` retains only its own facade label. Detail rejects extra keys and values outside its reason's schema.

#### Codex failure snapshot and retention

Test 41 gate snapshots use schema v7, retaining the v6 null Bot fields. The
`observation` names the latest actual AD read's `sampledAt` and closed `source`
(`engine`, `helper` or `cleanup`); a helper-parsed rollout has its own sample
time/source. An engine read supplies no fresh rollout summary. The original
failure snapshot stays frozen through cleanup. Legacy schemas remain readable;
Test 78 continues to use v6.

For Test 41, `codex-failure` also names the gate `substage`, polled `seq` and
`part`. Substages distinguish the probe, basic and burst inputs, crash recovery,
successor and both trailing-sigil cases. The production-delivery deadline
remains 180 seconds. `codex-receipt-export-refusal` reports a closed reason and
sent/matched/unmatched input counts; it cannot replace the primary verdict.

`codex-delivery-metadata` follows the existing private scan/publication path.
It exports per-part record counts, attempt time/kind/number and binding-presence
flags, fixed byte length, trailing-sigil class, closed wait reasons and exact
user-receipt counts. History survives queue compaction. A null receipt count
means no complete observation; zero requires a complete scan. Text, paths,
session values and login values are excluded. These synthetic diagnostic
controls establish no native qualification and change no delivery gate.
Before crash recovery starts the parent's queue, its already-read child
journal feeds the same private scan-first history, preserving attempts and
refusals that startup compaction removes.

Each caught scenario failure attempts an atomic write to `<scenario root>/codex-delivery-state/failure-evidence/codex-failure-<mode>.json` before cleanup stops the engine or kills native rows. Modes are `ai`, `gate`, `observe`, `crash-worker`, `start`, `deliver`, `recover` and `unknown`. Pre-containment refusals and the crash-worker's intentional SIGKILL are exempt; trusted startup failures emit `codex-startup-failure {errorClass,reason,detail}` without a snapshot, before any native agent exists.

The version-1 schema has exactly these fields; `row` and `rollout` may be null when no observation is available:

| Field | Fixed projection |
|---|---|
| `version`, `mode`, `failure` | `1`, a mode above, and exactly `{errorClass,reason,detail}` from the shared mapper |
| `rollout` | `{size,incomplete,recordCount,lastRecordKind,lastRecordOffset}`; size in bytes, nonnegative safe integer capped at 2,147,483,647; count and offset bounded by 33,554,432; offset may be null |
| `rollout.incomplete` | Boolean after parsing starts; null before parsing, including an oversize read. A damaged complete record keeps false and the successfully parsed prefix |
| `rollout.lastRecordKind` | Null before any record; otherwise `session_meta`, `turn_context`, `message`, `task_started`, `task_complete`, `token_count`, `item_completed`, `thread_settings_applied`, `world_state`, `error`, `turn_aborted`, `function_call`, `function_call_output`, `custom_tool_call`, `custom_tool_call_output`, `user_shell_command` or `unknown` |
| `row` | `{state,matched,jsonlPathPresent,sessionIdPresent}`; presence and match values are booleans. `matched` has exactly the five identity field names in the catalogue |
| `row.state` | `pending`, `waiting`, `working`, `ask_user`, `check_permission`, `ended`, `missing`, `paused` or the `unreadable` fallback |

Summaries come from the actual in-memory AD/file observations, with no diagnostic re-read. A changed instance, session or rollout path clears the rollout summary before resolution/read; an unchanged context keeps the last good summary if a later read fails. The first fatal callback latch freezes its diagnostic, stage and snapshot; selection requires a present latch and `Object.is` on the thrown value, including NaN and undefined.

If cleanup alone fails, its first caught failure attempts the same snapshot and emits one `codex-failure` with stage `cleanup: engine stop`, `cleanup: native row kill`, `cleanup: transport close` or `cleanup: auth contract`. A preceding scenario or cleanup failure keeps its record and snapshot; later cleanup failures add neither. A snapshot write failure prints exactly `recorded: codex failure snapshot unavailable`, while preserving the original failure, exit status and remaining cleanup.

The snapshot is at most 4,096 bytes, published by private temporary-file rename with file mode exactly 0600 in an owned `failure-evidence` directory whose permission bits must be 0700; special directory bits are ignored, including S_ISGID inherited from a setgid parent. Unsafe existing files/directories are refused without mode repair.

The shell failure hook passes that folder only for Codex, after the final-states argument to `ai-failure-diagnostics.ts capture`; capture strictly reprojects each fixed mode file, refusing unsafe, oversized, changed or invalid data. Valid snapshots become `event: "codex-failure-snapshot"` records in retained `real-agent-failures.jsonl`; absent/invalid files emit only `status: "missing"` or `status: "invalid"` for that event. CLI calls without the folder and Claude capture keep their existing behavior.

The no-value boundary applies to `codex-failure`, the snapshot and its retained projection: no native error text, paths, session IDs, row values, rollout content or argument text. Existing transcript projections and driver records keep their established, separately scrubbed contract; these diagnostics do not change their retained fields.

Alongside its native and model records, each trial emits exactly one
`duplicates:` line, `tokens:` with input/output/cache-read/cache-creation
counts, `recorded: codex-completed true` and the login evidence below.
The job rechecks the install against the host probe before running trials.
Each `real-agent-result:` row and `job-codex.json` carry `codexNative`
(image ID and installation proof) and the verified `version`.

The coordinator checks all 15 identities, actual model, completion, usage,
logs and inspected image. Before acknowledging each trial it checks both
streams, the ordered proof and host-confirmed handoffs. Totals include
observed duplicates and usage on failure when output is certified.

Bounded polls use 120 s ordinarily, 180 s for delivery/completion
and 300 s for launch. No unchanged automatic paid retry is permitted.

Codex fixtures verify exact receipt matching independently of AD readiness and typed refusals. Native composer ownership and soft-wrap presentation are not CSCB contracts.

The driver PATH retains the scenario tmux shim. multipart releases a successor only after the actual completed part acknowledgement; crash audit joins actual pre-compaction completed evidence to the surviving suffix without restoring journal records.

Test 41 and the five exact heavy entrypoints above must call `assert_codex_d1_safety` in their own shell before PASS. It requires no CSCB server or process record, positive harness spawn/send and agent-director tmux evidence, and no tmux outside that chain, finished-row kills or deletes. Empty/malformed logs fail, and the EXIT trap rechecks the original logs after cleanup; see Closing assertions below.

**Login evidence for Test 41, Test 78 and heavy trials.** Follow the
[login contract](../docker/README.md#codex-admission-login-and-scratch-lifecycle).
Test 41 finishes `cscb_codex_delivery` before activating `cscb_codex_gate`.
The crash worker can only observe the gate's login.

Heavy AC11/12/15/20/106 use 15/6/1/2/1 serial consumers per trial.
From before activation through successful finish, a private `.cscb-consumer`
label binds relative script, trial and instance.

[The proof reader](../scripts/codex-auth-evidence.ts) matches compact
`recorded: codex-auth-contract` rows to script, trial and instance order.
Check `checkpoint`, `instance`, `privateHome`, `privateRegular`, `authPhase`,
`scratchConfigPresent`, `allowed`, `unknownKeyCount`, `keyNames` and
`nativeSpawnRecorded`.

| Checkpoint | Required evidence |
|---|---|
| Initial `prepare` and each `before-activation` | `absent`, no auth file, `privateRegular: false` |
| `activation` through launch, idle, any recovery and `before-removal` | `active`, `privateRegular: true` on verified tmpfs. Safe file replacement preserves the home. |
| `cleanup` | `cleaned`, `privateRegular: false`, auth absent. Only this row carries `persistenceVerified: true`. |

Reject symlinks at every phase, including dangling links after cleanup.
Config starts absent, with two `postspawn` checks bracketing the home-bound
native-spawn receipt. Later checks and retries accept only permitted native
metadata with that provenance and record key names alone.

After the last consumer, require these three lines once in order. Use
trial 0 for either gate and 1–3 for heavy scripts, including their
`real-agent/` path prefix.

```text
recorded: codex-auth-context <relative-script>:<trial>
recorded: codex-auth-private true
recorded: codex-auth-cleaned true
```

On failure too, verify the writer stopped, persist any safe refresh and
remove private auth before the next activation. Unsafe cleanup or a scan
failure withholds uncertified diagnostics and stops further login use.
Never export scratch homes or use real credentials in host tests.

Supply the same `CI_ANTHROPIC_*` environment directly to the `/ci` runner
and every verdict-reader call. Codex runs only in local disposable containers.
`/ci-live` has its own container and test workspace.

The six synthetic Codex suites are `codex-config-keys.test.ts`, `codex-delivery-controls.test.ts`, `codex-ai-controls.test.ts`, `codex-gate-controls.test.ts`, `codex-failure-controls.test.ts` and `codex-failure-snapshot.test.ts`. They cover strict bounded child checkpoints, atomic markers, both durable pair IDs, marker-first consistent reads, diagnostics before kill, completed multipart acknowledgements and compaction-preserved FIFO evidence.

Use the [synthetic grants and calibrated read spies](../docs/testing-guide.md#real-agent-evidence-and-heavy-runner)
for generation, refusal and alias checks.

`codex-failure-controls.test.ts` extracts the actual driver/helper throw sites and catch, tests the facade/unknown split across all 88 pinned AD classes with original rejection identity, oracle and global fallbacks, undefined/NaN latch selection and leak checks. Startup controls execute the real `startupFailure` before packed bindings and after facade-context installation.

Round-2 controls execute the actual waiting, completion and cleanup retirement polls: recovery and bound exhaustion for each retryable class, rollout-row and `find-missing` recovery, mixed counts, the 1000000 cap and a final not-ready result. Negative controls keep every other facade class, unknown/primitive/non-AD errors, identity mismatch, damaged records and non-read rejections immediately fatal.

They also require oracle precedence before retry sleep, no further sleep when a transient read spends the deadline, and exactly 250 ms with time remaining. Retry-record write failures must preserve the original bound rejection or latched oracle diagnostic and frozen snapshot; leak checks cover the records and retained failure.

`codex-failure-snapshot.test.ts` checks every mode's actual catch/cleanup ordering, first-failure retention, context changes, strict private bounded atomic files and writer failure. Unsafe existing folder/file modes must be refused with their modes and bytes unchanged.

`ai-failure-diagnostics.test.ts` checks the Codex-only retention argument, strict reprojection and retained snapshot secrecy. Both shell adapters execute the extracted real CLI block to verify snapshot-folder forwarding for Codex and its absence for Claude.

These controls use synthetic inputs; the separately indexed native fixture integrity checks above establish no native acceptance.

`codex-ai-controls.test.ts` executes the driver's completion polls and actual multipart callback through the production engine with synthetic rollouts and a simulated clock, checking initial session/path publication within the original deadline, immediate rejection of lost/invalid bindings, terminal native failures, accurate stages and blocked later sends. AC106 controls preserve independent windows when the first send's session is empty and reject foreign nonempty sessions. `codex-delivery-controls.test.ts` covers AD readiness without pre-input session/path facts, refusal rechecks before keys, post-input Conversation binding, bounded schema-preserving capture and stable-file reads; it also requires each AI prompt's `case` label for criteria 15 and 106 to equal its oracle's. Actual SIGKILL stays between successful text return and Enter.

[Host-safety audits](host-safety.test.ts) pin the import graph, including
the shared login reader, `codex-crash-barrier.ts`, `codex-failure.ts` and
`codex-failure-snapshot.ts`. They check the guarded bridge import, driver,
crash worker, five heavy entrypoints and shared helper. Secrecy audits
cover config/model readers, fake login helpers and control suites.

`delivery-receipt.test.ts` checks failure-only Claude delivery projections, fixed reasons, secret sentinels and unchanged FAIL/cleanup ordering. `fmk-launch-pending-dialog-wait.test.ts` checks test 26's exact existing recovery-result poll within `LOG_WAIT_S=30` before `get_line`, preserving counts, outcomes and timing bounds.

See [the testing guide](../docs/testing-guide.md#real-agent-evidence-and-heavy-runner) before adding an execution surface or import. Controls are unpaid and cannot supply native acceptance.

#### Serving Codex Bot (Test 78)

[`integration/test-78-fmk-real-codex-bot.sh`](integration/test-78-fmk-real-codex-bot.sh) runs the packed CSCB server with one real Codex Bot, one typed stub-Claude peer and fake Slack. It uses production configuration, reviewed apply, launch, delivery, MCP and relay paths on published AD 0.22.0 and verified Codex CLI 0.179.0 with gpt-6.1-sol. The stub proves coexistence, routing and the Claude side of Agent Switch; existing real-Claude gates supply native Claude evidence.

Only bootstrap Test 1 is an implicit prerequisite, so Test 78 is independently selectable from Test 41. It remains in discovery and the image inventory but is excluded from the implicit local full selection; the operator's combined selection runs both gates in dedicated login-bearing shards. Use [the operator procedure](../docker/README.md#commands-and-evidence), never a host-native invocation.

The [current fixture qualification](#codex-gate-and-heavy-ai) records the complete recorded three-Start capture and unchanged receipt schema. Final-tree native Integration remains separate from that selective run and its real-record units; the [release pin](#pinned-ad-release-and-uncertain-input-coverage), [login prerequisites](../docker/README.md#codex-admission-login-and-scratch-lifecycle) and serving assertions below remain unchanged.

Integration still requires fresh evidence on the final commit, package, image, runtime and client even after a local full-selection PASS.

Historical 0.166.0 captures, synthetic results, dry plans and install verification establish neither current native acceptance nor measured timing.

At preparation and before each probe, spawn or resume, Test 78 checks the
private mode-0700 wrapper against the reviewed script and requires the
[verified native install](../docker/README.md#what-the-base-holds). A missing or
non-executable `bin/codex-code-mode-host` beside `bin/codex` fails with
`code-mode-host-unavailable`.

The selector forwards AD's lone `--version` probe unchanged after
verification and adds no launch record. Only validated spawn and resume
arguments receive policy flags. Each real launch records the run ID
and verified install in the private selector history.

AD's read-only resume goal check has a separate helper path. It preserves
the image, contained HOME/CODEX_HOME, active login and verified-install
checks, forwards only the [closed helper grammar](../docker/README.md#commands-and-evidence)
unchanged and adds no TUI policy flags or launch evidence. Its private
`bot-goal-helper.jsonl` contains only outcome, timestamp and instance;
retention projects those closed fields into `goal-helper.json`.

Prepare seeds the empty startup helper/selector mark before owner activation.
Each successful leg requires AD `waiting` and exactly one accepted helper
before each actual resume selector, with no rejected or extra calls.
Fresh-spawn, reuse and server-only recovery legs require none. This check
runs outside N3's measured window and preserves existing launch counts.

For each reply, Test 78 checks the Slack router's structured MCP completion
in the AD-bound turn. It accepts a legacy `mcp_tool_call_end` or a paginated
`item_completed` carrying a completed `McpToolCall`. A direct request must
match the namespace, name, arguments and call ID.

In Code Mode, a nested call has its own ID and must fall between a single
`exec` request and its matching output. Printed output alone cannot establish success. The Slack stub must
independently confirm the same Bot, destination, thread, text and time window.

The [scenario helper](integration/lib/codex-bot-scenario.sh) records all 21 legs independently and preserves failures. Later legs require safe login checks. Setup, final evidence and cleanup failures also fail the script.

If the `tools` leg fails, it attempts to restore channel delivery to `all` through reviewed configuration before later legs run. It returns the original failure status even if restoration succeeds; restoration failure adds `recorded: codex-bot routing restoration failed` and can leave later legs affected. Successful tools legs retain their prompt-free native restoration without an extra configuration apply.

| Legs | Required evidence |
|---|---|
| `delivery-strict`, `delivery-open` | Three channel and three DM inputs per mode: ordered exact receipts/completions, queued-before-delivered reactions by authoritative stub sequence, prompt-free replies to the exact destinations and separate peer traffic. |
| `tools` | A top-level reply, an edit of that post, a reaction on the input, history containing the post and a change to mentions. Require each native operation once in order with no router permissions. Restore all through its own native assignment, checking both ignored and restored intake. |
| `files` | Independent upload and attachment download with matching digests, byte counts and contained transport evidence. Require a prompt-free native `download_attachment` on the seeded message, followed by its own completed reply. |
| `relay-allow`, `relay-deny` | Exact shell command shown in Slack; request token, click and delivered decision bound to the allowed or denied filesystem effect. |
| `question` | Question in Slack and a reply to the person's answer in its thread. |
| `schedule-interject` | Actual cron acceptance followed by interjection, with ordered native receipts/completion. |
| `reminder`, `reminder-opt-out` | One reminder after silent completion, then none throughout the observed due interval after the confirmed per-Bot opt-out, with the server default still enabled. |
| `instructions-shared`, `instructions-own`, `instructions-agent` | Source-only signatures from inherited shared Operator instructions, the Bot's own Operator file and its `AGENTS.md`, without Recall; edits distinguish cold resume from a fresh Conversation. MCP instructions replace neither Operator file. |
| `restart-server` | Restart CSCB alone. The surviving native process keeps the Conversation and answers the memory question and instruction probe. |
| `mcp-recovery` | First input after same-port server replacement reaches the surviving Codex process before its own MCP re-initialization. Require the exact reply through the new session. |
| `restart-clean`, `restart-stop-start`, `restart-death` | Same Conversation and remembered conversation-only fact across named `clean_restart`, `stop --stop-bots`/start and session death. Check first ordinary input and instruction-tail use afterward. |
| `switch-claude`, `switch-codex` | Each direction preserves the old running row across confirmation and the first server restart, then carries accepted, undelivered input through a second restart to the new Agent/session; the independent peer remains unchanged. |
| `n3` | Test 32's attributed call stream and sliding/turn-end/empty-queue oracle for the serving Codex Bot; see [call-budget checks](../docs/testing-guide.md#agent-director-call-budget-checks). |

**First delivery after each Start.** Three of these legs each give a separate PASS or FAIL for the first dispatch and its own confirmed receipt. Match the CSCB server's call and successful return to the AD row, trail and verified native launch in the same run.

| Start in serving order | Leg | First input and launch evidence |
|---|---|---|
| Plain `spawn` | `delivery-strict` | First strict channel push. Match the initial waiting row and insertion time to one ordinary spawn without collision, reuse or resume. |
| `resume` | `restart-clean` | Memory question after the marked clean restart, before the signature probe. AD moves the ended or missing row to pending and the launch must keep the same session and path. A server-only restart cannot count. |
| Finished-ID `reuse` | `switch-codex` | The Slack item queued after the Claude row ended must still be unsent when CSCB stops. After the collision, AD archives that session and reuses the ID for a fresh Codex launch. |

Only agent-director (AD) supplies `waiting`. CSCB uses no bootstrap input, prompt in argv, `allow_pending`, TUI reading, transcript-derived readiness, Codex Busy Send or special grace period. AD can publish the session and `jsonl_path` after real input, in which case the engine binds the receipt to that path when it appears.

Match the marked input to the first journal send after the launch call and the first physical key pair, including failed attempts in the ordering. Require exact fixed text with `no_enter`, then Enter alone, both successful on AD's waiting row. A launch count, successful send, Slack reply or later input cannot replace that receipt.

Require one exact native take-in in the bound session at or beyond the saved pre-send EOF, between send and durable delivery. The journal's `delivered` record and the completed turn must identify the same receipt by path and byte offset, with matching UUID when recorded. Reject previous-life receipts, reused offsets on the same path and out-of-order delivery.

Reply prompts separate exact text from surrounding punctuation, including generated signatures and the remembered fact. Delivery uses tokens such as `STRICT78-CHANNEL-1` and `OPEN78-DM-3`. The native arguments and Slack post must match the expected bytes exactly, preserving internal hyphens and omitting surrounding punctuation.

Each observation checks completion, model, positive input and output usage and the 180 s limit for the current leg's accepted inputs. A successful tool-only turn needs no final prose. A non-null error on `task_complete` fails the turn even with valid tool output and usage.

Slack timestamps identify the originating leg even after late acceptance, and reminders follow their original input. The scheduled leg owns cron and ordinary interjections. MCP recovery rechecks the specific server-restart input it uses.

For each accepted input, match every fixed part to one attributed successful typed send and one durable receipt in FIFO order. Upload and download check their own inputs independently. A stuck earlier input can fail its owner without changing another leg's result.

Duplicate detection spans all legs and counts only successful typed sends, even when an earlier receipt is missing. The final audit requires one PASS per leg and rechecks all 21 legs together for FIFO and completion. It verifies the install again and matches all three checks to the private run, selectors, first sends and recomputed receipts.

Test 78 opts into `agent-director-shim.log.send-exits` before server startup. For each `send-keys`, the shim waits for the AD child and records its exit status. Match the exit to the call by start time, shim PID and parent PID.

Only exit zero counts for typed-send attribution, including Agent Switch. A pending call contributes no delivery proof, and a missing exit fails the final audit. Other scenarios continue to use the attempted calls in the main log.

All six router tools are preapproved by the production launch arguments. For the tools, upload and download turns, require zero AD permission requests or unproven requests, Slack permission posts or clicks, PermissionRequest hooks and decisions. Check the full populations, without selecting only expected tools or successful output.

The tools turn requires exactly the initial reply, edit, reaction, history read, mentions assignment and final reply, in order. Restoration requires its own assignment to all and completed reply. Bind every non-reply operation's exact arguments and successful MCP result to the input's own native turn; retain Slack effects, ignored/restored intake and complete output accounting.

Upload and download each require their own exact native operation and completion. Download must target the seeded channel and attachment message; a wrong target, repeated or extra call, missing result or unexpected permission fails the leg. Passing turns submit no router permission click. The common failed-leg drain below can deny an unexpected request, preserving failure without authorizing the tool.

After a leg fails and on every poll for Bot readiness within a leg, the harness checks for late CSCB prompts. It clicks Deny once per outstanding request only when AD reports the live, undecided Codex request and its token, Bot, channel and buttons match the top-level Slack post. The check also runs while waiting for a late post to appear. It leaves foreign, closed and non-router dialogs alone.

Each denial records `stale-tool-prompt:<tool>` and fails the observing leg, even if the Bot then becomes ready. The tool suffix is one of `reply`, `react`, `edit_message`, `fetch_messages`, `download_attachment` and `set_channel_delivery`. An unrecognized router tool gets the same bound one-shot Deny and fails with `stale-tool-prompt:unknown`, without disclosing its name in diagnostics. Router requests never qualify for an Allow. A lost acknowledgment never triggers another click.

Any router permission evidence fails, even if the native operations finish. Only verified prompts from the separate shell Allow and Deny legs enter the expected Slack output count; their exact command, token, delivered decision and filesystem-effect checks remain.

The Persona Prompt File exceeds 16,384 UTF-8 bytes. The Operator signatures appear beyond that boundary and never in workload prompts. The harness rechecks the own-file tail after each restart and return to Codex, while `AGENTS.md` supplies a distinct signature.

The own-instructions leg checks fresh-Conversation identity only after the first real instruction input, exact receipt, completed native turn and expected instruction-derived reply. Readiness may lack a session; the completed input must belong to the newly published AD session, never the old or another Bot's session. Its temporary `resume_enabled=false` setting is restored on success or failure, preserving a failed leg and failing on restoration failure.

At the start of `instructions-agent`, restart only CSCB to load the restored `resume_enabled=true`. The original Agent-file reply must come from the surviving native Conversation. Edit the source-only signatures in `AGENTS.md` and the selected own Operator file without a configuration review. The named clean restart must resume that Conversation and return the edited Agent-file signature and the original Operator signature. A fresh Conversation must then return the edited Operator signature. Only after those checks does the harness adopt the new expectations. The temporary resume setting goes through review and apply and is restored on exit. A failed own or Agent instruction leg marks dependent restart, MCP and switch probes failed with `instruction-baseline-unverified`.

Each transition marks the AD row, observation time, input count and byte lengths and hashes of the selector, AD trail, shim, send-exit and server logs. Check the original prefixes before using the marked suffixes. AD's `started_at` records row insertion and stays fixed on resume.

`cscb_ad_calls_between` attributes calls by matching the parent PID and call time to a recorded CSCB process lifetime. The instruction probe, clean restart, stop/start and death each require one CSCB resume call for the instance, one `ad.resume.moved_to_pending` for that session paired with CSCB's successful return, and one matching resume selector before native take-in. Restoration or competing reuse fails the check.

AD must report waiting on the same instance, session and transcript, and the completed turn must belong to that session. Server-only restarts allow no new native launch.

Test 78 starts the server with `session_restart_delay: 1`, `health_check_interval: 0` and `messages_waiting_grace_period: 0`. Both switches need an immediate waiting notice before their next restart. Both named `clean_restart` calls use that startup delay. A live edit would take effect only at the next server start. After teardown, the CLI requests `POST /named-restart/relaunch` and checks AD for the new launch. An acknowledgment alone cannot pass the leg. Server-only recovery still requires the same native launch and first input before MCP initialization.

Before restarting CSCB, record each persona’s Slack socket tickets after the old server stops. Wait for a new open socket for each persona before pushing any message. This check reads only the Slack stub record. AD still determines Agent readiness.

In `restart-stop-start`, the harness keeps the private tmux server alive with `exit-empty off`. It checks that both AD rows stopped and the same owned server has no sessions before starting CSCB. Only a presence flag and a closed AD readiness reason enter the stop checkpoint. The ordinary scenario exit trap reaps the server. A pending launch or a readiness-unavailable reason cannot authorize input. The harness verifies and saves the previous applied record while CSCB is stopped and sets the next startup delay to zero. Session death, both Agent Switch legs and final shutdown run with automatic restart disabled.

For each Agent Switch, mark the startup completion count while CSCB is stopped. Wait for a new two-persona completion after the first restart and recheck both identities before pausing the old Agent. With automatic restarts off, require AD to show that same launch ended and the queue to hold one accepted, undispatched input. Check both again with CSCB stopped.

Mark Slack before the push. Use the shared waiting-notice matcher to identify exactly one successful root post for this Bot and destination, one waiting message, automatic restarts off and a valid rendered age. Bind its sequence and response timestamp to the push and checkpoint, then register the observed text and time once before the peer audit.

At the stopped checkpoint, mark the selector, AD trail, shim, send-exit and server logs by byte length and SHA-256. The second startup must preserve those prefixes. Use `cscb_ad_calls_between` to attribute the initial collision, selected-Agent same-ID reuse and typed calls to that server. Require one AD reuse archiving the ended session and a matching CSCB success before typing, with no resume or competing replacement. AD records whole seconds, so its start second must overlap the proved reuse call and return. Switching back requires a fresh Codex launch and a session distinct from the original Codex session.

Both directions require one durable attempt, successful typed text and Enter, and one exact session-bound receipt per fixed part on the new Agent. Only schema-validated compact markers and same-sequence reply-reminder metadata are excluded from the delivery count. An accepted interjection remains a separate input. The Claude direction uses the canonical stub's structured receipt and AD waiting and permits no Slack output from that stub turn. The Codex direction also requires completed native tool/reply evidence and instruction-tail use. Later observations and final closure recheck the saved switch evidence against full histories and old/new transcripts.

**Retained first-delivery evidence.** The login owner scans the private output and the finished log before publication. Keep the package/client/runtime line, leg verdicts, `duplicates:`, `tokens:` and the eight matching lines below in the [certified shard script log](../docker/README.md#test-78-first-delivery-proof), allowing other output between them.

| Count | Line after `recorded: codex-bot` | Required contents |
|---|---|---|
| 1 | `native=<release> model=gpt-6.1-sol` | Exactly the verified 0.179.0 release. A version label or banner is insufficient. |
| 1 | `first-run` plus compact JSON | `id` (24 lowercase hex digits), `began` and `install` with `selected` and `release` (`version`, `target`, `archiveSha256`, `executable`). |
| 3 pairs | `first-delivery` plus compact JSON, then `<leg> PASS` | One pair per Start in the order above. Each check carries `kind`, `leg`, `verdict` (`PASS`), `run` (the same `id`), `version`, `instance` (`cscb_codex78`), `calledAt`, `selectedAt`, `returnedAt`, `dispatch` (1), `firstSeq`, `binding`, `textAt`, `enterAt` and `receipt`. |

The receipt contains `seq` and `binding` matching the check's `firstSeq` and `binding`, plus `offset`, `at`, `deliveredAt` and `completedAt`. Sequence and binding start at 1 for spawn and increase strictly across checks, with gaps allowed. The binding is the one-based position in the append-only AD session/path list, so the proof needs no session ID, transcript path or input text.

Times are epoch milliseconds. Preserve fractional shim precision for `calledAt < textAt < enterAt`, require completion within 180 s of text and a positive receipt offset below 32 MiB. Every check starts after the previous receipt's delivery and completion, allowing equal timestamps.

[The validator](integration/fixtures/codex-bot-records.ts) scans the entire log and accepts exactly eight matching lines of at most 2,048 characters each. Missing, extra, malformed, stale, out-of-order or contradictory proof fails the gate.

If a leg fails before recording its check, it emits `first-delivery` with just `kind`, `leg` and `verdict` (`FAIL`). A later assertion can fail the leg without changing an earlier check verdict. Either failure prevents PASS.

The fixed reasons distinguish run or install mismatch (`first-delivery-run-invalid`), launch (`first-delivery-launch-invalid`), first dispatch (`first-delivery-dispatch-invalid`), receipt (`first-delivery-receipt-invalid`) and invalid summary (`first-delivery-proof-invalid`). Existing native, receipt, lifecycle and switch checks retain their own reasons.

Check that each native `reply` selects `reply_in=thread` with the expected `thread_ts` or `reply_in=channel` without it. This includes file uploads. Every `chat.postMessage` and `files.completeUploadExternal` record must match exactly one explicit expected effect by method, Bot, channel, thread or intentional top-level destination, payload, success and time window. Expectations come from completed own turns, AD-bound permission checks or individually verified switch waiting notices. Both peer routing checks and the final check after server shutdown compare the complete population before any text or thread filtering.

MCP recovery uses existing timestamped access, initialized and admission logs, with a complete saved log prefix after stop and a different server process on the same port. The required order is first accepted input/native take-in, old-session request on the fresh server, unambiguously attributed anonymous initialization, then a distinct session admitted to the same persona and the successful own-turn reply through it. The unknown-session 404 follows the fresh registry's existing branch and its `server-startup-wiring.test.ts` control; no raw status/header instrumentation is added.

Missing links or overlapping anonymous initializations fail closed; a separately mapped peer initialization is allowed only when unambiguous. Server PID/start ticks identify only CSCB's replacement process; all agent state comes from AD.

The file fixture generates a per-run CA in private scratch and routes only `files.slack.com:443` through a loopback CONNECT listener, with normal TLS validation and trust limited to the CSCB process. Native/AD children and the stub peer shed the CA/proxy variables; production URL, redirect and bearer rules stay in force. Opt-in Slack `file_evidence` retains upload digests/counts and completed file IDs; download proof records the path, bearer presence and bytes served, never bearer values or exported file bytes.

For stub-Claude, a contained wrapper clears those trust/proxy variables and execs the unchanged canonical `stub-claude.sh` beside its unchanged `stub-mcp-session.ts`. A bounded unit control verifies both copied files and the wrapper.

The Slack stub accepts the multipart `body` field sent by `WebClient.filesUploadV2`, the legacy `file` field and raw bytes. Upload completion records its validated destination from `channel_id` and replaces invalid channel or thread values with fixed markers.

Upload proof checks unfiltered completion records against the exact Bot/channel/thread/file ID, bytes/digest and successful own native `reply`, including its file path and destination arguments, within that call/result and completed turn. Download has its own independent verification and cannot supply the upload's time window.

History stays enabled. The same validated attachment goes into the exact replies map and the existing history under the fixture channel and timestamp. Download requires one authenticated TLS request with the expected byte count and digest and a matching inbox file. A missing request log reports `download-request-log-missing`.

Test 78 uses one owner for `cscb_codex78`. It prepares the private
mode-0700 Agent Folder without auth and activates the regular login file
when arming the launch watch. The guarded selector preserves CSCB's
arguments and applies file-login, on-request and workspace-write policy
to spawn and resume.

Selector checks, server, clean and Session restarts, MCP recovery and both
Agent Switch directions reuse the active `codex_home` without reseeding.
Even on failure, require verified managed-Bot teardown, no survivor, the
terminal AD check and [login proof through cleanup](#codex-gate-and-heavy-ai).

Re-review the `codex_bot` manifest and guarded imports on source changes.
Never import the executable observer in host tests.

Test 78 runs `assert_no_server_tmux`, `assert_no_cscb_include_finished` and `assert_no_cscb_delete` in its own shell before PASS, with the existing EXIT cleanup recheck. It never uses the six-entry D1 closing-assertion exception: Test 41's no-server/no-reply rules apply only to D1.

Usage and scratch checks run on exit; scenario cleanup retires the file host and removes its private CA/key material. No login, settings, raw transcript or Agent Folder belongs in retained artifacts.

CI takes the first line beginning with `FAIL:`. Test 78 keeps poll and
in-leg diagnostics under `recorded:` and prints
`FAIL: codex-bot <leg> <reason>` when a leg fails. The first failed leg
therefore supplies the headline even when earlier polls failed and recovered.

The reason comes from the same closed `BOT_EVIDENCE_FAILURE_REASONS` list
as the snapshot. Unknown errors become `evidence-unavailable-or-rejected`.
Diagnostics never include arbitrary error messages, paths or Slack/native text.

Each failed leg retains its first snapshot under
`/test-results/test-78-fmk-real-codex-bot.sh.evidence/<leg>/`; final script or
cleanup failure retains `exit/` before scratch deletion. Each snapshot contains
`codex-bot/` (including bindings and saved rows), `server.log`,
`ad-cscb_codex78.json`, `ad-cscb_peer78.json`, `agent-director-shim.log` and
its `.send-exits` file when present.

Snapshot copies of `codex-bot/launches.jsonl` and saved launch entries
retain only validated `at`, `instance`, `resume` and `session`. Raw arguments
and the selector's private `run` and `install` fields stay out.

These summaries share the same snapshot budget. A passing leg with a turn longer than 60 seconds retains only `codex-rollout-tail.json` under its leg directory. A long leg made up of short turns produces no tail. Timing alone does not change the verdict.

| File | Fields | Limits |
|---|---|---|
| `reasons.json` | `reason` gives priority to the first stale prompt, then the first unexpected file prompt, then the latest unresolved failure. The default is `evidence-unavailable-or-rejected`. The optional `stale` array preserves repeated prompt reasons in order. | Five most recent distinct reasons in `recent`, including recovered failures, and up to 512 stale observations. |
| `journal-summary.json` | Present fields from `kind`, `seq`, `part`, `send_kind` and `attempt`, plus `compact` on accepted markers and `state` on reply reminders. Integers and enum values are validated. Physical order and duplicate intents survive. Explicit foreign-instance rows are excluded. | Latest 512 rows from the saved observation belonging to the currently selected unresolved assertion. If no assertion remains unresolved, use the current codex78 queue. |
| `launch-summary.json` | Shim spawn and resume attempts with `atUs`, `pid`, `parent`, `instance`, `verb`, spawn `agent` and `reuse`. Decode before log redaction and omit arguments. These rows alone cannot establish caller ownership or success. | Latest 512 launch rows in the bounded shim log. |
| `codex-rollout-tail.json` | For each turn over 60 seconds, `startedAt` (epoch ms), `elapsedMs`, `status` (`complete`, `aborted`, `superseded` or `open`) and `events` with reviewed `kind` and `afterMs` since turn start. | Latest 512 slow turns, last 16 complete `event_msg` records per turn. Other kinds become `unknown`. |
| `slack-api.json` | Fake Slack `record.jsonl` API responses with `method`, `channel`, `thread_ts`, `result` (`ok` or `error`) and `textBytes` (UTF-8 byte count or null). | Latest 512 rows. Unknown methods become `unknown`. Only scenario channels and valid thread timestamps survive. |
| `codex-tools.json` | Reviewed `tool` name or `unknown`, `approval` (`allow`, `deny` or `unknown`) and `outcome` (`ok`, `error`, `missing` or `unknown`). | Latest 512 calls from one rollout. Call IDs join results in memory only. Success alone does not prove approval. |

Journal observations are bound to the assertion history used to select the failure reason. A successful retry resolves only its own wait; its old snapshot cannot replace another unresolved failure's evidence.

A missing, rejected or evicted snapshot for the selected assertion produces unavailable evidence, as does any existing invalid or unsafe saved entry, including falsy JSON roots and dangling links. A genuinely absent saved file permits current-queue fallback only when no assertion remains unresolved. Bounded private observation envelopes stay in scratch; only revalidated summary rows are exported.

The tail uses AD-bound Codex sessions observed during the scenario, including both Conversations when a leg starts fresh. It measures each `task_started` through completion, abort, the next turn or the snapshot time for a still-open turn. A gap after the last event shows how long the rollout was silent. The tail omits raw identifiers, paths, messages, arguments and results. Unsafe or unowned rollouts are skipped.

Each wait has a private ID shared by its retries. Only a successful retry
of that wait clears its failure, so a successful download leaves a failed
upload's reason intact. A one-shot success clears nothing.

A refused AD pause records `switch-pause-refused` for that switch direction.

Only an `exit/` snapshot with the default `evidence-unavailable-or-rejected`
and a recognized prior failed leg substitutes `aborted-after-failed-leg`.
It sets `failedLeg` to the last such leg. A specific exit reason takes precedence.

Only catalogue values survive a damaged journal. Wait IDs stay in scratch.

**Check the session before attributing calls to a leg.** Start with
`ad-cscb_codex78.json`. For a Codex row, match `instance_id`, `session_id`
and `jsonl_path` to `instance`, `session` and `path` in `codex-bot/bindings.json`.

The writer uses the current Codex row when it supplies both `session_id`
and `jsonl_path`. If the AD read fails, the row belongs to another Agent,
or either field is missing, it tries the last entry in `codex-bot/bindings.json`.
That entry must belong to `cscb_codex78` and the rollout must match its session.

An unavailable AD row can therefore accompany a populated tool list from
an earlier session. Compare the selected session and path with the leg's
saved AD observations and leave calls unattributed if they cannot be matched.
Even a matching rollout can span several legs.

For a row-array summary, `[]` means no rows were observed and
`{"unavailable":true}` means the input was unreadable or rejected.
The summaries omit Slack text, blocks, token hashes, tool arguments,
output and transcript text.

The runner appends the full script log separately. The shared `fmk-texts.ts`
printer skips empty writes because Bun would truncate an append-open log.
Test 78 also redirects configuration checks' stdout to `/dev/null`, leaving
stderr and the check's exit status available to the scenario.

Directories and files use modes 0700 and 0600 respectively. The writer
omits `auth.json` and `.codex` at every depth to satisfy the remote
credential-path checks, refuses links and withholds other credentials and
TLS material. It applies the debug, diagnostic and Slack redactors before
writing and copies no raw transcript or login.

Copied AD JSON, including `codex-bot/initial-row.json` and current
`ad-cscb_codex78.json` / `ad-cscb_peer78.json`, is decoded before redacting
string values and keys, then serialized again so escaped URLs cannot break
JSON syntax. Credential fields are withheld; rejected or oversized inputs
retain fixed unavailable markers instead of raw data.

Each snapshot holds at most 128 files, 1 MiB per file and 4 MiB total.
Large logs retain complete tail lines. Oversized records and unavailable
observations use fixed markers and an incomplete-evidence diagnostic.

The lane stages artifacts under each shard's `/test-results` bind.
Collab1 scans names, complete relative paths and contents against all
observed generations.
Only a complete PASS or a certified script FAIL transfers evidence, with
[v2 digest checks](../docker/README.md#resume-and-combined-verdict) at sender,
receiver and merge.

A certified FAIL preserves the lane and logs for diagnosis, skips the heavy
job and fails the gate. Find the snapshot under
`collab1/evidence/lane/shard-N/test-78-fmk-real-codex-bot.sh.evidence/`.
If safety is uncertain, the sender withholds the tree. Follow the
[remote recovery instructions](../docker/README.md#refusals-and-recovery).

`codex-bot-failure-evidence.test.ts` drives the remote producer with a
private synthetic home and stub commands. It checks the lane copy before
reporting, private modes and removal of `manifest.json.tmp`. It checks both
outcomes for leaked data, including nested errors.

### fmk scenarios

The startup sweep makes one service-filtered `list`, then selected Full Row `get` enrichment for each supported, unprotected applied persona's own `cscb_<key>` instance, live or finished, before its latch/cwd verdict. A stray gets one `get` just before its own kill when a hold needs its directory; kept pre-persona rows and strays swept with no hold set get none. Unconfigured own-ID rows use light identity/state facts for retired-entry clears; their note-only diagnostics need no read. Ambiguous own-row reads retain the shared settle confirmation budget. Refused-protected rows receive no get. Sweep call counts include the selected startup reads; test-32's delivery measurement windows start after the sweep.

Each fmk scenario of agent-director's handoff to CSCB, §7 (lifecycle scenario),
is one script, named here; scenario 14 has no script, and scenario 17 is a
closing assertion of server-backed fmk scripts. Test 0 is the harness's
self-check, not a scenario.

The separate [serving Codex Bot gate](#serving-codex-bot-test-78) uses the same server-backed closing assertions and cleanup checks.

Migration fixtures stop all workers and sessions with the still-installed CLI, reconcile every row to `ended` or `missing`, and verify those exact terminal states and metadata survive the released installer. Any later live coverage rebuilds its fixtures after upgrade; no agent runs across installation.

Compatibility fixtures driving pre-0.12.0 agent-director releases must keep
that release's original flags, schema, result keys and install layout;
version and schema guards must precede old-release seed calls. Switch to
the current contract only after the actual release installer migrates the
fixture. Swapping an old binary into an already upgraded fixture tests
CSCB's version-floor refusal and must leave the migrated layout intact.

Keep legacy spellings confined to the documented compatibility helper
bodies, including readers of mixed upgrade logs, with a comment explaining
the pre-0.12 contract. The old-name audit in `tests/fmk-source-audit.test.ts`
exempts only those bodies and checks their expected legacy-line counts;
never exempt a whole file or the integration tree, or rename old-release
contracts to satisfy a zero-match audit.

| Scenario | Script | What it covers |
|---|---|---|
| 1 | `test-13-fmk-switch-over.sh` | The switch-over from a pre-persona 0.10.0 fleet, with genuine 0.10.0 persona conversations freshly replaced once with memory kept, to this build on agent-director Phase 1, by docs/migration.md's maintained runbook (leg A), then a `clean_restart --server` on Phase 1 that resumes every persona (leg B) and this build's refusal of agent-director 0.10.0 (leg C) |
| 2 | `test-14-fmk-kill-fails.sh` | A kill that really fails launches nothing, keeps the row and routes one alert; see fmk scenario list |
| 3 | `test-15-fmk-prefix-neighbour.sh` | Original Typed reconnect leaves a hand-made prefix neighbor untouched. The separate covered restart requires one conditional pause and explicit Busy Send resume, same native Conversation, exactly one replacement worker and unchanged neighbor session/window/pane/PID with no targeted calls. |
| 4 | `test-16-fmk-conflict.sh` | A session holding a finished row's name latches the persona until it ends |
| 5 | `test-17-fmk-launch-pending.sh` | A resume held at the startup-trust dialog reads `pending` and is never forced; see fmk scenario list |
| 6 | `test-18-fmk-wedged.sh` | A wedged tmux gets no destructive action and one alert per persona; a refused/running startup leg and subsequent confirmed refusal/restoration cycle prove service isolation, retained Conversation, peer progress and refused-time FIFO replay; see fmk scenario list |
| 7 | `test-19-fmk-reuse.sh` | A reuse spawn brings a finished row up when no resume can; see fmk scenario list |
| 8 | `test-20-fmk-old-binary.sh` | Old binaries are refused and a swap to one stops the server; see Scenarios 8, 23 and 24 |
| 9 | `test-21-fmk-teardown.sh` | First-launch child-environment boundary; teardowns that meet a conflict stop nothing; `clean_restart`'s two forms; see fmk scenario list |
| 10 | `test-22-fmk-wrong-server.sh` | A `find-missing` from another tmux environment marks nothing, and the own-id latch clears; see fmk scenario list |
| 11 | `test-17-fmk-launch-pending.sh` | A failed fresh spawn waits out G and is brought up once `missing`; see fmk scenario list |
| 12 | `test-19-fmk-reuse.sh` | A `missing` row beside a leftover, and an `ended` row with a stale label, come up by reuse once the session is gone |
| 13 | `test-17-fmk-launch-pending.sh` | A paused bot's immediate resume meets "still stopping" once and succeeds later |
| 14 | none | A stale `serve` after the install. It tests agent-director's own `serve` process, so it is agent-director's to verify: CSCB has no script and runs no check for it |
| 15 | `test-14-fmk-kill-fails.sh` | A persona removal whose kill fails keeps the row |
| 16 | `test-14-fmk-kill-fails.sh` | An upgrade's first start with a failing kill keeps every row |
| 17 | server-backed fmk scripts | `assert_no_server_tmux`: no bot server makes a tmux call of its own (see Closing assertions) |
| 18 | `test-19-fmk-reuse.sh` | A persona removed and re-added comes back fresh by reuse, never resumed |
| 19 | `test-16-fmk-conflict.sh` | Each kind of leftover session latches its persona, and each clears once it ends |
| 20 | `test-23-fmk-latch-recheck.sh` | The automatic cases use exactly their prescribed calls each interval (45 s by test override, 120 s in production). Neither preparation hold has automatic rounds. From AD 0.18.0 observations read the store, the note clears on the next CSCB get after its cause is removed, PN keeps a live worker with an absent recorded pane, relabelled rows may be marked by CSCB or the loop (each leg's store read is taken before the legs' events, so a mark cannot race it), and the no-launch-start row has no launch-start latch (other latches recorded under S8) |
| 21 | `test-24-fmk-stuck-launch.sh` | A launch stuck at an unrecognised prompt is aborted once at B and resumed |
| 22 | `test-25-fmk-pre-trust.sh` | Each launch's `pre_trust` is only logged; default/custom config-dir env isolation |
| 23 | `test-20-fmk-old-binary.sh` | The next patch above the Codex Bots floor launches with an `-rc.1` tag and development builds are refused; see Scenarios 8, 23 and 24 |
| 24 | `test-26-fmk-timing-settings.sh` | agent-director's timing settings are logged and govern CSCB's waits; see Scenarios 8, 23 and 24 |
| 25 | `test-27-fmk-unusable-name.sh` | An unusable recorded name latches with no tmux call and clears once the row is gone |
| 26 | `test-28-fmk-provenance.sh` | CSCB never touches `@ad_owner`/`@ad_pane`, whatever the tmux server's state; see fmk scenario list |

In `test-23-fmk-latch-recheck.sh`, a sweep-latched `labelnote` requires one
server Full Row `get --instance-id <id>`. A sweep-latched `nostart` requires
two, including confirmation at zero settle time. Shim order and timestamps
must place those reads strictly between `list` and latch, with all other
calls for that instance after the latch.

For those cases, Test 23 measures the first automatic interval from the
sweep's `list` timestamp. The server arms the timer when it sets the latch.

**Manual resume holds (Typed).** The [shim](integration/fixtures/agent-director-shim.sh)
uses one [counted refusal rule](#counted-key-faults) per stub persona, one for
each cause. Match each refused `resume` to its fault by PID, parent and shim
position. Both attempts must preserve the finished row, Conversation and two
queued interjections in their original order with the same item IDs.

- The [forced driver](integration/fixtures/fmk-driver.ts) may call only `version`
  and one `resume`, with no pre-read or latch-time read. It uses production
  classification without installing a persistent latch and reports `called=true`,
  `action=latched`, `counted=false` and `latched=true`. The error contains
  only `ErrInternal`, `STATE` and the validated cause.
- The server's shared `list --label service=cscb` precedes both Bots' calls. For each held
  Bot require a sweep `get` before the sweep summary, a transcript-persistence
  `get` at or after the summary, one plain collision `spawn`, a provenance
  `get` and the refused `resume`, in that order. Reject any other call for
  that Bot through stop, including a positional `get-many` read.

The stopped-server baseline and driver must leave both items unprepared.
Server recovery must add exactly one matching `fixed` preparation per original
sequence, in either completion order. Both items stay queued without a delivery
attempt, receipt or closure.

The server must post each fixed notice once and retain both holds past the
retry and re-check deadlines. The [text fixture](integration/fixtures/fmk-texts.ts)
reads the expected causes, notices and diagnostic from the installed package.
Reject counted failures and private output. A recovered sibling must ACK one
event and earn its exact receipt in the original Conversation.

Scenario 14 has no script by decision, not as a gap: the `/ci` suite covers
every §7 scenario except scenario 14.

Test 25 also covers b.o72 with the Slack/Claude stubs and pinned real AD.
Its new-persona leg injects `CLAUDE_CONFIG_DIR=<scenario>/inherited` only into
the real CLI start. For an unconfigured persona, the guarded scenario-store
read must find no saved selector and the launched stub must report it absent;
an explicitly configured persona must retain its own folder in both places.
Both rows' `config_dir` labels must match their resolved persona folders.
The opt-in `stub-claude-record-config-dir` file beside the stub enables
`stub-claude-config-dirs.jsonl`, containing launch identity and only that
selector's presence/value (false/null when absent). This proves the launch
environment, not native Claude's folder resolution. It does not cover a
pre-contaminated tmux server or contaminated rows resumed from before the fix.

### Scenario 1: the switch-over (Test 13)

`test-13-fmk-switch-over.sh` runs docs/migration.md's maintained switch-over runbook
("Switching over to agent-director Phase 1") in the container, as an
operator would, and replaces only the host-only parts lists. Its
header comment is the full statement; this is the outline.

The starting point. The script sets `SCENARIO_AD_START=0.10.0` before
sourcing `scenario.sh`, so its HOME runs agent-director 0.10.0 behind the
shim, with no store until 0.10.0's first `spawn`. Setup then:

- installs the published CSCB 0.10.0 tarball as a bun global install under
  `SCENARIO_ROOT`, its agent-director dependency pinned to the image's 0.10.0
  client (checked file for file except Bun's `.bun-tag` install metadata;
  changed, missing or extra non-metadata files still fail). Its CLI there is
  the old CLI, and the build under test later takes the same install path;
- writes the pre-persona `config.json` (two routed channels) to
  `$HOME/.claude/channels/slack` (the old state directory, a real directory;
  neither `$HOME/.config/cscb` nor the new directory exists, as on a host of
  0.13 or earlier; test-30 covers the 0.14.0 and 0.15.0 layouts), with the
  host's other files the runbook names: a crontable targeting channels, an `/interject` caller file naming
  channels, `access.json` and the Slack token variables (fake tokens, in a
  file never sourced);
- seeds the fleet with `seed_prepersona_fleet`, one row per routed channel
  named and labelled as 0.10.0 does, each with a running stub worker, and
  starts no pre-persona server;
- starts the loopback Slack stub with `--record`, records the operator's
  dated go-ahead for this container as an entry in the switch-over log (the
  harness plays the operator; the go-ahead is the operator's own) and unpacks
  the build under test into a staging directory.

Following the runbook. Each step is entered once, in order, through
`runbook_step <n>`, which reads the step titles from the package's maintained docs/migration.md
through `switch-over.ts steps` (the staged build up to step 7, the installed
build from step 8) and prints the title. It fails unless `<n>` is the next
step and, on entering steps 4 to 10, fails if a bot server of the scenario
runs (a live `server.pid`, or the port answering). Each host-only part is replaced only
through `runbook_substitute <n> <kind> <reason>`, inside step `<n>`'s
section. Every record a step asks for goes to the switch-over log.

| Step | Substitutions declared |
|---|---|
| 1 | `operator-go-ahead`, `one-socket`, `claude-code-check-skipped`, `staging-build-under-test`, `container-settings`, `slack-fixtures`, `prompt-wording-skipped` |
| 2 | `autostart-skipped` |
| 3 to 6 | none |
| 7 | `staging-build-under-test`, `slack-fixtures` |
| 8 | `operator-go-ahead`, `harness-stops-agents`, `release-install-script`, `container-settings` |
| 9 | `no-agents-restarted` |
| 10 | `prompt-wording-skipped`, `autostart-skipped`, `container-list` |
| 11 | `expire-skipped`, `prompt-wording-skipped` |

Points where the script meets the runbook:

- Steps 1 and 8 confirm the go-ahead (`operator-go-ahead`): each fails the
  run unless the switch-over log still holds the go-ahead entry the harness
  recorded before step 1 ("no go"), then records the confirmation there.
- Step 3 runs the old package's own `stop --stop-bots` through the old CLI
  (`cscb_run`), against the seeded fleet on 0.10.0.
- Step 7 points the global install's agent-director override at the
  image's pinned client tarball, installs the build under test over the
  same install path, compares its files against the staged package (excluding
  `node_modules` and the exact `.bun-tag` basename recursively), checks the
  pinned client it resolves with the
  image's `ad-client-check.sh --package`, then exports `SCENARIO_CLI`
  as that path's CLI, so later starts and the trap's stop use the new build.
  Each persona's credentials file is written by the new CLI's `credentials`
  command, run with a generated `curl` wrapper first on its PATH that sends
  its Slack API calls to the stub (declared as `slack-fixtures`).
- Before step 8, `seed_010_row` creates each persona's own conversation through the actual 0.10.0 harness path, with no `tag_prompt` label or `--append-system-prompt-file`. The harness records its `session_id`, saves its memory bytes and ends its worker before migration. These are genuine earlier-release conversations, separate from the pre-persona fleet.
- Step 8 takes the store's online backup with `ad_store_backup`, then runs
  the release's `install.sh` in the scenario HOME and re-shims
  (`install_ad_release`). It reads the settings again through
  `switch-over.ts settings` on the installed build and checks that a `get` of
  each seeded row shows no `launch_started_at`.
- Step 10 starts the new CSCB live through the CLI at the install path, each
  persona's working directory in the stub's startup-trust mode, and waits for
  each persona's row to read `waiting` within B, CSCB's launch bound from
  step 8's settings.
- Step 10's launch-start check (`container-list`) samples
  `agent-director list --state pending` back to back, through the harness
  call from a subshell of the scenario's shell, from before `start_server`
  until every persona row reads `waiting`. Every sample must exit 0, and
  every row a sample shows as `pending` must have a `launch_started_at`;
  a row returned in another state has moved on since `list` selected it and
  is skipped, with moved-on sightings counted in the step-10 result line.
  For each persona, agent-director's trail (the scenario HOME's
  `~/.config/agent-director/ad-trail.jsonl`, the records after its length noted
  before the start) must show that the row's first `ad.spawn.state_transition`
  moves it from `pending` to `waiting` by SessionStart, with no
  `ad.send_keys.called` record whose `row_state` is `pending`.
  Pending observations bracket the checked interval: from the end of the
  earliest sample showing the row as `pending` to the start of the latest
  such sample. Every sample wholly inside that interval must show the row
  as `pending`. At least one authoritative pending sample is required;
  zero interior samples is valid. The trail event timestamp can follow the
  state commit and does not bound this interval. The post-install check,
  recorded in the switch-over log as the runbook says and nowhere else,
  states the pending sighting count, observation bounds and interior sample
  count for each row, plus the total skipped moved-on sightings.

Health ticks run through config: the persona configuration sets
`health_check_interval` (shorter than leg A's wait) and
`session_restart_delay`. The stub's MCP session keeps each persona connected,
so a tick does not reconnect it. Once every persona's session is connected,
the script waits until the bot server has read each persona's row on three
more ticks, and fails, naming it as a harness defect, if a tick reconnected
or relaunched a persona.

Leg A's checks, each its own `fail` naming the persona or row. CSCB's calls
are the agent-director shim's lines from step 10's start on whose parent is a
CSCB process:

- after the migration, a `get` of each seeded row shows no
  `launch_started_at` (step 8);
- every earlier-release persona conversation starts fresh once: a plain spawn of its instance id collides, followed by exactly one `--reuse-finished` spawn and no resume. Each replacement carries `tag_prompt=1`, has a changed `session_id` and keeps its saved memory bytes. The start pass counts every persona fresh-spawned and none resumed;
- pre-persona rows are kept and never resumed: no CSCB call names a pre-persona seeded
  instance id, and each seeded row is still present;
- each persona's startup-trust dialog is cleared through agent-director: the
  bot server's `read-pane` and `send-keys` on its own row, before the row
  read `waiting`;
- no unknown or UNAVAILABLE error leads to a delete, kill or respawn: CSCB
  makes no `kill` or `delete` call, and exactly one colliding plain spawn plus one fresh reuse per persona;
- no persona reaches the restart cap: no restart-cap line in `server.log` and
  no cap notice in the Slack stub's record;
- no post repeats: no two `chat.postMessage` requests in the stub's record
  share a channel and text. The check logs how many posts it compared, and
  fails unless there are exactly 0, since nothing in the scenario posts;
- the stub's record captures the personas' Slack traffic: its lines from
  step 10's start on hold, for each persona's label, at least one
  `apps.connections.open` request and one `ws-open`.

Leg B: a `clean_restart --server` on Phase 1, after step 11. The script verifies each replacement's `tag_prompt=1` and reads its
`session_id` with `get`, then runs the new CLI's
`clean_restart --server` from the install path through `cscb_run`, so it and the
server it leaves are recorded CSCB processes. It runs in the background while
the harness reads each persona's row with `status` from the scenario's shell.
Each persona's working directory stays in the stub's startup-trust mode, so the
resumed worker shows the dialog again, and the stub re-fires SessionStart
while its row reads `pending`. Two bounds apply:

- `clean_restart` must end within the installed package's precheck and
  teardown bounds (`precheckBoundMs` and `teardownBoundMs` from
  `src/cli-teardown.ts`, at `config.json`'s call timeout and `exit_timeout`),
  plus the harness's bound on the CLI's `stop` (`SCENARIO_STOP_CLI_S`) and the
  CLI's daemon startup wait;
- each row must read `waiting` within B_R of `clean_restart` ending: the
  stopping window and G as step 1 recorded them, plus one health tick.

Leg B's checks, each its own `fail` naming the persona or row. The bot
server's calls are its shim lines after the restart:

- `clean_restart` exits 0, leg A's bot server is gone, and a new one runs and
  answers on the port;
- the restarted server's start pass completes, each persona's session
  connects again, and the server reads each row on three more health ticks
  with no reconnect;
- at most one still-stopping refusal per persona (a `server.log` line naming
  it with the still-stopping phrase), with no restart scheduled beyond one
  per refusal;
- each persona comes back through a collision then a resume: a plain spawn of
  its instance id (no `--reuse-finished`) and then a resume of that id, one
  more resume per refusal (and at most one more spawn). The restarted server
  logs its `ErrInstanceIdCollision` line for the persona, one per spawn with
  no refusal (at most one per spawn with one), the first between the first
  spawn and the first resume;
- the row reads `pending` with a launch start until it reports in, from the
  harness's reads: every read that starts after the bot server's resumed line
  reads `pending` with a launch start until one reads `waiting`, within B_R;
- the same from agent-director's trail (`ad-trail.jsonl` in the scenario
  HOME's `~/.config/agent-director/`, the records after the length noted before
  `clean_restart`). After the last resume call, the script waits for the
  matching `ad.resume.moved_to_pending`, SessionStart `pending`-to-`waiting`
  transition and applied (`upsert_outcome: updated`) `ad.hook.fired` for
  the same instance and saved conversation. Missing, foreign, stale or
  unapplied evidence and ambiguous multiple pending/waiting transitions fail. Trail
  publication may follow the harness's waiting read; no cross-observer
  timestamp ordering is required. Any sampled pending row still needs a
  launch start;
- SessionStart completes without automatic startup `read-pane` or
  `send-keys` calls after the last resume and before the waiting observation;
- the conversation is kept: the row keeps the `session_id` read
  before, and the worker in its session's pane was started with
  `--resume <id>`;
- with no refusal, the start pass counts every persona resumed, none
  fresh-spawned and none not brought up (with one, none fresh-spawned);
- no CSCB `delete`, no `kill` by the restarted server, and every persona row
  and pre-persona row is still present;
- the stub's record lines from before `clean_restart` on hold no post
  (exactly 0) and, for each persona's label, at least one
  `apps.connections.open` request and one `ws-open`.

Leg C: this build refuses agent-director 0.10.0. The script stops leg B's
server with its bots through the new CLI (`stop --stop-bots`), fails unless
the stub's record holds at least one `ws-open`, waits until it holds as many
`ws-close` records as `ws-open` (every Slack socket the stub opened closed),
and checks that no tmux session
is left. It then notes the lengths of the shim log, the stub's record,
`startup-errors.log` and `server.log`. `swap_ad_binary 0.10.0` replaces only
the binary behind the shim and checks the shim. The script compares the
binary with the image's 0.10.0 and never runs it against the migrated store.
It then starts the new CSCB with `start --live`. The version required is the
installed package's `PHASE1_FLOOR_VERSION`. Each check is its own `fail`:

- `start` exits non-zero, with its server-failed line;
- it alerts once: exactly one new `startup-errors.log` entry, the
  `ad-system-install-too-old` entry naming 0.10.0, the client minimum and the Phase 1 floor, and
  exactly one new `server.log` line carrying that label and matching it;
- the stub's record has no new line: no `auth.test`, no
  `apps.connections.open`, no WebSocket and no post;
- no server runs, nothing answers on the port, and no tmux session exists;
- every agent-director call in the window is a `version` call. The refused
  server exits before it writes its PID file, so it is not in the CSCB
  process record. The leg therefore reads every shim `call` line added in the
  window, not only the CSCB-parented ones. It fails on any launch, kill or
  delete from any parent and on any harness call, and needs at least one
  `version` probe.

`swap_ad_binary release` then puts the release back behind the shim,
checked against the image's binary. The `version` probes of leg A's and leg
B's servers are `assert_no_cscb_include_finished`'s positive control.

The script closes by checking that steps 1 to 11 were each entered once, and
runs the no-repeated-posts check again over the stub's whole record, logging
how many posts it compared (none: nothing in the scenario posts). It prints
the switch-over log and ends with `assert_no_server_tmux`,
`assert_no_cscb_include_finished` and `assert_no_cscb_delete`.

The host check. `tests/fmk-switch-over-runbook.test.ts`, run by plain
`bun test`, reads docs/migration.md's switch-over section through the shared step
reader (`runbookSteps`, `tests/test-helpers/runbooks.ts`) and the script's
marker calls. It fails unless the script enters steps 1 to N of docs/migration.md
once each, in order, and declares exactly the substitution table above, each
inside its step's section, with every marker a top-level line with a literal
step and kind. So a change to the runbook's steps fails until Test 13
follows it.

The same suite executes the real comparison/refusal blocks for the old
resolved client, the step-7 staged package and the step-7 release-client
checker over scratch trees. Each runs the same nine-case matrix: identical
content and metadata-only `.bun-tag` pass; changed, missing and extra
content fail both with and without metadata; another hidden file fails.
Changed-content cases keep the same version, ruling out a version-only
check. These fixtures do not perform a Bun install, resolve the client or
run the full image-only checker.

`tests/ci-live-docker.test.ts` separately audits that `Dockerfile.test`
copies the current checker into each run's image over the cached base.
That source audit proves the build wiring; actual image delivery and the
complete switch-over remain integration checks.

### Scenario documents

[testplans/README.md](../testplans/README.md) indexes the local scenarios.
Tests 1–3 retain their canonical prose specifications in
[install-startup](../testplans/install-startup.md),
[dry-run-spawn](../testplans/dry-run-spawn.md) and
[cozempic-restart](../testplans/cozempic-restart.md). Their scripts execute
in that order; each depends on its predecessor.

Other scripts describe their legs and assertions in their header comments.
The [resume scenario](../testplans/resume-after-reboot.md) has separate Slack
prerequisites; Test 4 covers its direct resume path without Slack.
[Live acceptance](../testplans/live-acceptance.md) is run manually or through
`/ci-live`, separately from `/release-test` and `/ci`.

### Persona dry-run configs

Every script runs against a persona config written inside the container, never
a config or credentials file from the host:

- Every `start` but the live starts of Test 0, Tests 10, 12 and 29 and the
  fmk scenarios runs with `SLACK_DRY_RUN=1`, and every `start`
  runs with the token environment variables unset. Dry run reads no
  credentials file, so a dry-run script never creates the credentials files
  its config names, and it skips each persona's spawn with a persona-keyed
  log line (`dry-run: skipping spawn for "<name>" (key=<key>)`).
- Instances are persona-keyed (`cscb_<key>`); `stop --stop-bots` names each
  persona it tears down.
- Tests 1 to 3 share one config, written by Test 1 to
  `~/.config/claude-slack-channel-bots/config.json`: `alpha` (two channels, both
  `delivery: all`, prompts to the first) and `bravo` (no channels, DMs on,
  prompts to `dm`). Test 2 checks the loaded persona count and the
  per-persona spawn skips against it.
- A leg that needs a different config writes it to its own temp
  `SLACK_STATE_DIR`, so the shared config stays as later scripts expect. Test 1
  does this to check that a pre-persona config stops `start` with the
  conversion error.
- Test 4 runs without dry run but opens no Slack connection: its driver builds
  a one-persona config in memory and spawns under a stub `claude`.
- Test 0 and Tests 5 onwards each write their own config into their own
  scratch state dir (see Scenario helper), never the shared one. Tests 5 to
  12 and Tests 29, 50 and 70 run in their shard container's shared HOME; Test 0
  and every fmk scenario run in their own HOME. Test 0, Tests 10, 12, 29, 50
  and 70, and the fmk scenarios are the scenarios outside dry run (see Slack stub).

### Execution model

Each shard is a container of its own, started from the run's pinned test
image. `docker/entrypoint.sh` sets up testuser's Claude config, then runs
`tests/runner.sh` as `testuser` with the arguments the host runner gives that
shard (see The in-container runner and the in-shard files). The runner runs
only the shard's assigned scripts: test-1 first, then the others in
canonical order.

Test 1 installs the package per shard, checks its resolved agent-director
client (`ad-client-check.sh --package`, then `fixtures/phase1-client-check.ts`)
and starts the daemon. Tests 2 and 3 share that daemon as one scheduling
unit (Test 3's `# ci-requires: test-2`). Test 4 uses the installed package.

The first failure normally stops that shard. `--keep-going` continues
independent scripts after verified cleanup, with explicit `notrun` reasons
for blocked prerequisites or unsafe cleanup. Every failure counts and
login safety failures always block further login use.

Test 0 and Tests 5 onward require only Test 1's install. Each starts any
server in its own state directory on its own port and stops it before exit.
Codex gates also require dedicated shards.

Tests 5–12, 29 and 50 share one HOME, agent-director store and tmux server
without a shim within their shard, using unique persona names. Test 0 and
every `-fmk-` script isolate HOME, agent-director install and store, and
tmux server under their own `SCENARIO_ROOT` (see Scenario helper).

Test 10's live start runs the server's start sweep (`reconcileOrphans`,
`src/session-manager.ts`) over its shard's shared store. The sweep kills each
live `service=cscb` agent-director row whose persona is not in Test 10's own
config (and each live row with a foreign instance ID or another working
directory, and each live row with no persona label), deletes no row, and
records the key of every row whose persona is absent as retired. A finished
row is never killed. So every row an earlier script in the same shard left
behind stays in the store after Test 10's start, and Test 12's live start
does the same to Test 10's rows when the two share a shard. Test 29's first
live start does the same to the rows of every earlier shared-mode script in
its shard, Tests 10 and 12 among them when they are there, so those rows stay
too; its second live start, after a plain `stop` with both workers running,
keeps Test 29's own two rows, whose persona, instance ID and working
directory match its config, and the start pass reconnects both personas.
Test 50's two live starts, before and after its own plain `stop`, act
the same way. The
sweep reaches only its shard's shared store: an fmk script's rows are in its
own store, which no other script's start sees, and no shard sees another
shard's store.

### Sharding

`/ci` runs the run's scripts in N shards, up to 6. The effective N is found
in the worktree (see Script names, prerequisites and canonical order).
Admission then takes exactly that N for a run with `--shards` or
`--inject`, or, for a run with neither, the largest N up to it that fits the
host's memory and CPU, down to the isolation minimum: one dedicated shard
per Codex script plus an ordinary shard when ordinary units are selected
(see `docker/README.md`'s `## /ci: the sharded run`).

- **test-1 first, in every shard.** Every shard installs the package for
  itself; test-1 belongs to no scheduling unit.
- **Whole units, balanced.** Every other script goes into exactly one shard,
  inside its scheduling unit, and a unit is never split. Units are placed
  longest first into the ordinary shard with the smallest expected total, from the
  duration table (see Script names, prerequisites and canonical order, and
  The duration table).
- **Dedicated Codex unit:** its shard runs exactly test-1 and that script,
  with no other prerequisite; only dedicated shards get the login mount.
  The implicit local full selection includes Test 41 and excludes operator-only
  Test 78, so its minimum is two shards: one Codex and one ordinary.
  Selecting either Codex gate alone may use one; both need two dedicated
  shards, plus an ordinary shard if ordinary work is also selected.
- **Independent tracks.** After reserving the workload, ordinary Track A
  starts while Track B waits for login. Track B runs selected Codex gates
  serially, [seals each handoff and checks retirement](../docker/README.md#codex-admission-login-and-scratch-lifecycle),
  host state and scans before release. Track A can continue, with late
  output scanned without rereading the login.

  Neither track alone is a full gate.
- **Per-shard limits.** Each shard has its own wall-time limit (see The
  duration table), and its container its own memory cap, PID limit and CPU
  limit (see `docker/README.md`'s `### Shard containers` and
  `### The per-shard memory cap and out-of-memory kills`).
- **Private state.** Each shard has its own `shard-<k>` at `/test-results`,
  HOME, agent-director store, tmux server, daemon, PID file and server log.
  The tarball and shared performance-lock file are read-only. Only dedicated
  shards add `/tmp` tmpfs and the read-write `/run/codex-login/auth.json`
  bind for the sole shared change, verified login write-back.
- **Shard failures.** Fail-fast and keep-going apply within each shard.
  A login safety failure blocks later login use even if the first reported
  error was an ordinary test failure. Independent ordinary shards can
  continue unless an interrupt, run deadline, memory watchdog or host
  runner error stops the run.
- **One merged verdict.** After all shards end, the host runner checks
  retained results or the limited status of withheld shards and writes
  one verdict (see Verdict file format). Eligible `--shards 1` runs keep
  serial order and the selected failure mode.

### The in-container runner and the in-shard files

`tests/runner.sh` runs inside one shard container, as the container's PID 1
(through `docker/entrypoint.sh`'s `exec`). Its first step is the image-marker
check (see Image marker). It then takes its arguments, in this order:

```text
tests/runner.sh <shard number> <canary> [--keep-going] [--fail <file name>]... <file name>...
```

| Argument | Form |
|---|---|
| `<shard number>` | k, a whole number of at least 1, with no leading zero |
| `<canary>` | 32 lowercase hexadecimal characters, drawn at random for each shard by the host runner |
| `--keep-going` | optional flag, once before the `--fail` pairs; continue independent scripts after verified cleanup |
| `--fail <file name>` | zero or more pairs: an assigned script to record failed without running it (the `fail:` fault; see Fault injection) |
| `<file name>...` | the assigned scripts' file names, `test-<n>-<slug>.sh`, in run order, test-1 first, each once |

Malformed arguments (one missing or not of its form, a first script that is
not test-1, a script named twice, a `--fail` naming a file that is not an
assigned script or naming one twice) print one line on stderr beginning
`usage: ` and exit 64. Nothing is written.

Each shard runs its assigned scripts in order through `bash`. It writes only
the files below in `cscb-ci-<RUN_ID>/shard-<k>` under the [physical temp
parent](../docker/README.md#ci-run-cleanup), mounted at `/test-results`.

| File | Content | Written |
|---|---|---|
| `canary.txt` | the canary and one LF | before any script runs |
| `package.sha256` | the SHA-256 of `/tmp/package.tgz`, 64 lowercase hexadecimal characters and one LF | before any script runs |
| `result.txt` | one line per event, below | each line flushed whole as it is written |
| `<file name>.log` | the script's combined stdout/stderr and cleanup diagnostics | for each attempted script; a pre-measurement cleanup refusal can also leave a log for a `notrun` script |
| `dependency-fingerprint.txt` | the SHA-256, 64 lowercase hexadecimal characters and one LF, of one `<name>@<version>` line per installed package directory under `/test-repo/node_modules`, sorted bytewise with repeats removed | after test-1 passes |

`result.txt`'s lines, each ending in an LF, fields separated by single
spaces:

```text
start <file name>
end <file name> pass <s.mmm>
end <file name> fail <s.mmm>
notrun <file name> <reason>
done
```

`start` comes before each script and `end` after it, with the script's wall
time in seconds: digits with no leading zero but a lone `0`, a point, and
exactly three digits. `notrun` is written for each assigned script not
executed. The parser also accepts older reasonless `notrun <file name>`
records; malformed reasons fail closed.

| Reason | Meaning |
|---|---|
| `unsafe-cleanup` | Cleanup could not establish quiescence; no subsequent script runs |
| `fail-fast` | An earlier script failed and keep-going was not selected |
| `dependency:<file name>` | The named earlier prerequisite failed or was skipped; test-1 is implicit for every later script |

Reasons use that precedence. A skipped prerequisite blocks its own
dependents transitively. The runner reads only assigned scripts' validated
header prerequisites; it never discovers or runs additional scripts.
`results.json` version 1 preserves a supplied reason as the optional script
field `notrunReason`, and `summary.txt` appends `; <reason>` to that script's
line. An unrecorded/legacy reason stays absent; the host does not invent one.

A script named by `--fail` is not run. Its lines are `start <file name>` and
`end <file name> fail 0.000`, and its log begins with
`FAIL: <file name>: injected failure`; normal cleanup diagnostics can follow.

After each script's traps finish, the runner checks PID/start-time identities
in the disposable PID namespace without reading arguments, environment or
panes. It preserves initial infrastructure and the known test-1/test-3 daemon
for ordinary scripts. Other survivors get TERM, then KILL, and must disappear.

Scripts still need setup, teardown and prerequisites because process cleanup
cannot restore package or filesystem state. If cleanup fails, the runner
fails the script, blocks later scripts and appends `FAIL: <file name>: unsafe-cleanup`
on its own log line, even after output without a trailing newline.

Final cleanup includes the daemon and runs under the performance guard even
if that append failed. Verified cleanup releases the guard, then the runner
writes `done` or, if the append failed, exits 1 without `done`. On uncertainty
it emits `FAIL: runner.sh: unsafe-cleanup` and idles with the guard held and
no `done` until the host limit or stop fails the shard, even after passing ENDs.

After `done`, the runner idles and ignores SIGTERM to keep the cgroup's
kill count and anonymous memory available for the final reading. An
ordinary shard can exit normally after `done`. The host attempts to save
its Docker logs before removal.

A dedicated Codex shard must still be running at that reading so the host
can [seal the handoff before retirement](../docker/README.md#codex-admission-login-and-scratch-lifecycle).
An earlier exit fails the handoff even with `done`. The host may suppress
`docker.log` and withhold shard files, keeping only checked script status.

**Where to look after a FAIL.** Start with the [filtered verdict](../.claude/skills/ci/SKILL.md#4-report)
and saved arguments. The host writes `verdict.txt`, which may be the only
retained result. Use only certified files in the reported directory.

For runner failures check any retained `summary.txt` and `runner.log`.
For shard failures check available `result.txt`, `<file name>.log` and
`docker.log` under `shard-<k>/`.

For `FAIL: full PASS lacks matching verified Test 41 results` (exit 1),
the runner summary can show PASS with no failed shard. Check the retained
`results.json` against the actual invocation and the [run identity and
Test 41 requirements](../docker/README.md#codex-admission-login-and-scratch-lifecycle).
That reference also covers retention for unreadable display timings alone.

A printed refusal or PASS can still leave files behind. Follow the
[cleanup warning](../docker/README.md#ci-run-cleanup) before deleting anything.

### Known-flaky scripts

A script listed here is a known flake. A mismatch between two runs on one
tree (a default full run and a full run at its isolation-minimum shard count,
or the same two runs given one `--inject fail:<script>`) is a flake only when a selective run of that
script alone, repeated three times, both passes and fails at least once. The
script is then listed here and left out of the parity comparisons of the
delivery verification, and a default full run that fails only on a listed
script does not break the three consecutive passing runs the wall-time
criterion asks for. Any other mismatch, and any other FAIL, fails that
verification.

A listing changes nothing in `/ci` itself: a listed script still runs in
every run, and its failure still fails that run.

| Script | Symptom |
|---|---|
| None | No script is currently listed |

### Contained runner controls

`tests/runner-keep-going-controls.py` runs the real shell runner with harmless
synthetic scripts in a marked CI image. It covers fail-fast and keep-going,
transitive dependency skips, bootstrap failure, orphan removal, unremovable
survivors, injected failures, shared/exclusive measurement ownership and
cancellation. The late-final-cleanup control adds a synchronization barrier
to a scratch runner copy so a root-owned survivor appears after all passing
END records; production cleanup/result/lock logic remains intact.

These controls launch no native agent, integration scenario, AD process,
tmux server or network request. They establish process/lock behavior, not
arbitrary filesystem restoration or native latency acceptance. From the repo
root, with the existing base image available (no pull/build):

```sh
(
  CI_CONTROL_LOCK="$(mktemp /tmp/cscb-runner-control-lock.XXXXXX)"
  trap 'rm -f -- "$CI_CONTROL_LOCK"' EXIT
  chmod 0644 "$CI_CONTROL_LOCK"
  docker run --rm --pull never --user 0 --network none --read-only --cap-drop ALL \
    --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add KILL \
    --cap-add FOWNER --cap-add DAC_OVERRIDE --security-opt no-new-privileges \
    --pids-limit 128 --memory 256m --cpus 1 \
    --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
    --tmpfs /test-results:rw,nosuid,nodev,mode=1777 \
    --tmpfs /test-repo:rw,nosuid,nodev,mode=1777 \
    --mount "type=bind,src=$PWD/tests/runner.sh,dst=/source/runner.sh,readonly" \
    --mount "type=bind,src=$PWD/tests/runner-keep-going-controls.py,dst=/controls.py,readonly" \
    --mount "type=bind,src=$CI_CONTROL_LOCK,dst=/run/cscb-ci-performance.lock,readonly" \
    --entrypoint /usr/bin/python3 cscb-ci-base:v23 /controls.py
)
```

The root driver drops the runner to testuser/nobody. Extra capabilities let
the driver create and retire a survivor that the runner cannot kill; mutable
fixtures stay in container tmpfs. The only host mounts are the two read-only
source files and a fresh non-secret scratch lock. Never mount a host home,
socket or credential, reuse the real performance lock, or fabricate the image
marker. Inspect images/containers only through the safe inspection wrapper.

### Script names, prerequisites and canonical order

Test 74 follows Test 72 among this branch's current scripts, with only
`# ci-requires: test-1`. It belongs to the ordinary Scheduler lane (no native
agent/model calls or package download). Its script and helper are contained
in the ordinary test image; invoke it through `/ci test-74`
on the published runtime and matching client. It does not run on the host.

| Switch scenario | Prerequisite | Lane | Duration |
|---|---|---|---|
| `test-74-fmk-agent-delivery-switch.sh` | `test-1` | Scheduler | No measured `ci-durations.tsv` entry, so the runner uses its default estimate; add one only from a retained measurement. |

Test 74 proves real AD plus registered-hook fixture-worker transport and
queue custody, not native Claude/model acceptance. Its checks retain the
same conversation, both actual named-Bot restarts, old coverage until Launch,
exact receipts and FIFO, safe Held retirement, and no replay of delivered
items. The covered return leg releases both Messages before requiring their
shared Stop; Typed keeps predecessor-Stop gating. Launch checks pair the bounded collision/get/resume sequence with
post-return server outcomes, AD launch trail and a new worker process;
settled `get` rows need no pending-only timestamp. The history audit accounts
for every text and raw key, preserving invocation-bound outcomes and any
proven pre-input refusal before one successful typed transaction. Scratch
output/control descriptors reject live and dangling symlinks. After draining,
it observes real AD waiting and subsequent server
reconciliation before auditing the whole history again. The three ordinary
fmk closing assertions and success/failure leak scans apply. Candidate
SELECTIVE qualification remains distinct from the published-client FULL gate.

Test 75 (`test-75-fmk-agent-delivery-upgrade.sh`, prerequisite `test-1`) runs
in one disposable Local-lane container because it retrieves the exact
published bridge package and pinned historical AD artifacts. Invoke it through
`/ci test-75`; no model calls or
`-fmk-real-` leg is required. Its actual verdict stays SELECTIVE. The fixture's
[README](fixtures/agent-delivery-upgrade/README.md) records producer commit,
layout, generation, path relocations, package provenance, safety and receipt
oracles. `PUBLISHED_BRIDGE_0194_IDENTITY` is frozen from the published npm
0.19.4 tarball after source comparison (0.19.3 was never published to npm).
If npm lacks 0.19.4, or the registry or packed tarball serves a different
integrity or digest, setup fails rather than skipping. A different published producer commit requires complete
regeneration, never relabeling hashes.
The historical AD 0.18.8 client must match the registry's `dist.integrity` and
the frozen `PRE_AGENT_DELIVERY_AD_CLIENT_INTEGRITY` (printed by
`preAgentDeliveryClientIntegrity`); the registry publishes no `gitHead` for
agent-director, so the source commit is bound by the installer fetched at the
frozen commit and the binary, admin and installer digests.
Record each frozen-RC runtime run's identity and verdict with the gate
evidence; no host/static run proves it.
After all producers stop, the shared submission audit, native transcript and
retained receipt history require Alpha's 2+1, Bravo's 2+0 and Charlie's 2+2
items exactly once in their own sessions. An early exit scanner covers output,
worker/AD/shim evidence and explicit safe Slack argument metadata on success
and failure before releasing deferred diagnostics. Generator refusal controls
include manifest and producer-HOME symlinks/overwrites, not just materialization.

| Scenario | Prerequisite | Lane | Measurement |
|---|---|---|---|
| `test-75-fmk-agent-delivery-upgrade.sh` | `test-1` | Local | No duration entry; add one only from a retained measurement. |

`/ci` finds its scripts afresh in every run: they are the regular files in
`tests/integration` whose names match `test-*.sh`. A new script that follows
the naming rule runs with no other edit.

Each is named `test-<n>-<slug>.sh`: n a whole number in decimal digits (`0`
included, with no leading zero) and slug one or more lowercase letters, digits
and hyphens. `test-<n>` is the script's number form; the whole name is its
file name. Each of these makes every run `NOT RUN`, and no entry is skipped
silently:

| Problem | The refusal names |
|---|---|
| A `test-*.sh` file that breaks the naming rule, such as `test-5.sh`, `test-x-y.sh` or a number written with a leading zero | the file |
| A `test-*.sh` entry that is not a regular file: a symbolic link (judged as the link itself, never followed), a directory or any other type | the entry |
| Two or more scripts with one number | every file with that number |
| No script numbered 1, a missing `tests/integration` included | test-1 |

A script names the scripts it needs on one prerequisite line: `#`, optional
spaces or tabs, then `ci-requires:` in lowercase, then the names, separated by
spaces or tabs, each a number form or a whole file name. Any other spelling,
such as `# CI-Requires:`, is an ordinary comment that declares nothing:

```bash
# ci-requires: <script> [<script>]...
```

The line counts only when its `#` is the line's first character and it sits in
the header comment block. That block is the consecutive lines whose first
character is `#` after the first line (the shebang), up to the first line
whose first character is not `#`, such as a blank line or an indented comment.
Anywhere else the line is refused (see the table below).

A script with no prerequisite line needs only test-1. Naming test-1 is allowed
and ignored, in any script's line. Today only
`tests/integration/test-3-cozempic-restart.sh` has one:
`# ci-requires: test-2`.

Every script's header is checked in every run, full or selective. Each of
these makes the run `NOT RUN`:

| Header refusal | The refusal names |
|---|---|
| A word that names no script | the declaring script and the word |
| A prerequisite line with nothing after the colon | the script |
| A cycle | the scripts in it |
| A prerequisite that sorts after its dependent in canonical order | both scripts |
| A second prerequisite line, or one outside the header comment block (indented, below the block, or on the first line) | the script |

A cycle is a group of two or more scripts each reachable from every other
through prerequisite links, or a script other than test-1 that names itself.
Each cycle is one refusal, and the links inside it give no ordering refusal.
test-1's place first in every shard is no link, so a test-1 line naming
another script is the ordering refusal, naming both, never a cycle.

Canonical order is test-1; then test-2, test-3 and test-4, each when present;
then every other script by ascending number, so test-0 follows test-4 and
test-9 comes before test-12. In a shard, test-1 runs first and the shard's
other scripts follow in canonical order, so every prerequisite runs before
its dependents.

Shards are filled with scheduling units. test-1 is in no unit, since it runs
first in every shard. The units are the connected groups of the run's other
scripts, joined by their prerequisite links; a script with no link is a unit
of its own.

A unit goes whole into one shard, and each of its scripts runs once there.
Test-2 and test-3 form one unit; each membership or recovery split group is
independent, with no prerequisite beyond universal test-1.

The requested N is the `--shards` value, else 6. The effective N is the
smaller of the requested N and the number of units, but at least 1, so
`/ci test-1` runs one shard. The run uses the effective N, or the smaller N
admission picks for a run with neither `--shards` nor `--inject`.

Validation precedes Docker, the base-image check, packing, the admission
lock and any build. The runner checks arguments and any candidate files,
script names, duplicate numbers, test-1, the selection and prerequisite
headers, in that order.

Only a [gate-eligible invocation](#selective-runs) then requires the exact
`test-41-fmk-real-codex.sh`. If it is missing or renamed, the reader reports
`NOT RUN: A full gate requires test-41-fmk-real-codex.sh` and exits 2.
Restore the canonical script in `tests/integration/` before retrying.

The runner next checks Codex prerequisite isolation and the minimum shard
count, then faults and credentials.

The credential stage requires the selected Claude API key only
when the run's scripts, including prerequisites, contain a `-fmk-real-`
script outside the Codex filename classification. Full runs therefore
still require it; test-1 plus either or both Codex gates and no-model selections admit with
no key. Supplied API keys still reject empty, malformed or short values;
in keyless selections both supplied families are checked. A nonempty
`GH_TOKEN` shorter than eight characters also refuses any selection.
With no selected API key, the Docker child and shard arguments omit every
Claude variable, including model/base-URL inputs.

The first stage that finds a failure ends validation: its first failure is
the refusal's `NOT RUN: <reason>` line, and each other failure of that stage
follows as one detail line. Within a stage the failures come in this order:

- arguments, selection and faults: argument order
- script names: bytewise file-name order
- duplicate numbers: ascending number
- header refusals: the declaring script's canonical order, then the header
  refusal table's order; a cycle counts as declared by its first script in
  canonical order
- credentials: the selected API key (`CI_ANTHROPIC_API_KEY` for the host CI route) before `GH_TOKEN`; in a keyless selection, any supplied CI key, then supplied native key, then `GH_TOKEN`

### Selective runs

A SCRIPT argument or `--ad-candidate-dist` makes a run selective, even
when the candidate runs the whole implicit selection. A run with neither
is full. Only full runs without `--inject` are gate-eligible.

A SCRIPT is a number form (`test-3`) or a whole file name
(`test-3-cozempic-restart.sh`).

The implicit local full selection excludes only `test-78-fmk-real-codex-bot.sh`;
Test 41 remains included. Discovery and image checks still cover Test 78, and
the [combined Epic gate](#two-lane-integration-procedure) requires its explicit
operator evidence.

A number form matches only the script with
exactly that number, so `test-2` never matches `test-20`. A script named more
than once, in either form or both, runs once.

A SCRIPT that matches no script, such as `test-999`, makes the run `NOT RUN`
naming it, before the admission lock or any build. When several match
nothing, the first is the refusal and the others follow as detail lines, in
argument order.

The run's scripts are the local full population or explicitly selected scripts, their declared prerequisites
(added automatically, and transitively), and test-1, which is always added.
They run in canonical order. `/ci test-3` runs test-1, test-2 and test-3, in
that order, in one shard: test-2 and test-3 are one unit.

The operator-only exclusion is by exact filename, not test number. A dependency
on that gate is still followed and checked; invalid prerequisite/isolation
groupings fail rather than silently omitting required work.

Selective and injected runs skip the gate-only Test 41 inventory check.
Every script's prerequisite line still undergoes validation, including
scripts outside the selection. The runner computes units and effective N
over the run's scripts, so `/ci test-1` (no unit) and `/ci test-2` (one
unit) each run one shard.

A `fail:` or `timeout:` fault must name an existing script (a number form, or
some script's whole file name) that is one of the run's scripts. Otherwise the
run is refused, naming the fault and the script:
`/ci --inject fail:test-5 test-3` is refused, since test-5 is not one of the
run's scripts. A `leak`, `image-drift` or `kill` shard number must lie from 1
to the effective N, so `/ci --inject kill:2 test-3` is refused too.

A selective run is never a gate result. Its verdict shape is in Verdict file
format below.

#### Two-lane integration procedure

For a full check, derive coverage from the commit's scripts and classifiers.
Test-1 is repeated bootstrap, excluded from workload partition counts.
Test 75 runs locally because it installs packages from the npm registry and
downloads verified historical AD artifacts. The planner's `integrationScripts`
inventory and `otherLanes` partition count it exactly once in `otherLanes.local`,
absent from Lane 1; historical commits without Test 75 have an empty Local list.

| Lane | Execution |
|---|---|
| Lane 1 | Scheduler no-model scripts, excluding bursts, native tests, test-13/test-47, test-75 and batch-only test-31. |
| Lane 2a | Existing scheduler native Claude/package-install lane, including test-13 and test-47. |
| Lane 2b | `sched-lanes`: one exclusive 5-CPU batch, test-1 then 17 bursts ascending and test-31 last; operator-run test-41 and test-78 in separate shards on gmahoney-test2. Twenty workloads, excluding bootstrap. |
| Heavy | `sched-lanes`: commit-derived Claude invocations on scheduler hosts plus commit-derived operator-run Codex trials on gmahoney-test2. |
| Local | Test 75 in one disposable-container `/ci` invocation; see Test 75 above. |

Use the [scheduler lanes](../docker/README.md#the-scheduler-lanes-lane-2b-and-the-heavy-run) instructions for submission, operator handoff,
resume and `merge DIR`. The main driver never uses SSH. A missing or failed
collab1 part prevents PASS.

Its Codex runners use the [keyless operator environment](../docker/README.md#commands-and-evidence).
Every workload belongs to one lane, with unchanged assertions,
trial counts and pass rules. The seven planned jobs comprise four scheduler
jobs and three operator-host jobs (two integration gates and 15 Codex heavy trials).

Neither Codex gate enters Claude discovery/version multiplication or heavy AI criteria.
The kit does not execute `otherLanes` entries;
`merge DIR` alone neither runs Local Test 75 nor establishes its pass.

Retain
its separate same-commit script list, runtime/package/client identities,
SELECTIVE verdict and evidence in the complete-population accounting alongside
Lane 1, Lane 2a and the kit parts (including Test 31 in the batch). Keep the original local reference runners.

Leads must run scheduler bursts only through the exclusive batch kit:
`sched-lanes`, or the AD gate kit for AD release gates. No ad hoc scheduler
burst submissions, non-exclusive 5-CPU burst jobs or separate test-31 jobs.
Full kit PASS requires every burst and test-31; selected runs cover only the
requested scripts, normalized into one `sel-bursts` batch with ACK last.


Burst isolation defaults to `exclusive-per-host`, with one batch outstanding
through queueing and execution, pinned by `--host` to gmahoney-test or
gmahoney-test3 and retaining `--exclusive`. The unpinned `exclusive-serial`
and `exclusive-parallel` modes remain explicit options;
`shared-per-host` timing submissions are refused. Scheduler evidence
must confirm actual exclusivity at merge.

Exclusivity covers this scheduler's
jobs, not unrelated processes or storage shared across hosts.

The define-bug probes ran two batches in 49 and 57 minutes. No single-batch
runtime measurement exists yet; those two-batch results do not predict this
gate's wall time. Queueing, builds and host draining add time; queue wait does
not consume the run timeout.

Use fresh [lane and heavy contexts](../docker/README.md#resume-and-combined-verdict).
`sched-lanes.test.ts` checks both inventories, the reduced scheduler
records and the collecting kit's verifier with simulated transport.
A file-only digest cannot certify a resume, export or merge.

Leave `CSCB_TEST_DIAGNOSTICS` unset for gate measurements. Retain each lane's
script list, commit, diagnostic state, actual verdict and run evidence.
Retained scheduler evidence is mode-normalized because jobsched skips
setuid, setgid, sticky and world-writable `/out` members; original source
modes are logged as `SCHED-LANES-EVIDENCE-MODE` lines before copying.

The lane merge ignores diagnostic lines beginning with `SCHED-LANES-EVIDENCE-MODE`
followed by a space; every other `SCHED-LANES` line is protocol.
Hard-linked inputs become independent files; unsafe output, including paths
deeper than 64 components relative to `/out`, fails collection.

Every explicit SCRIPT invocation stays `SELECTIVE`, even if it names a whole
lane or every integration script; a selective PASS has reader exit **3**.
The caller judges complete combined coverage under its recorded authorization.

Do not turn individual verdicts into default-full PASS or change exit codes,
gate eligibility or cap eligibility. A default `/ci` with no arguments uses
the [implicit local population](#selective-runs). The combined Epic gate
also requires operator-only Test 78 evidence.

### Version-specific displayed-state coverage (b.iy3)

Tests 42 and 43 depend on test-1 and use fresh fmk HOME, store and tmux socket.
Test 42 selects the image’s current runtime (committed base 0.22.0; a candidate
overlay when one is given). Test 43 selects separately verified off-PATH
0.17.0 through `SCENARIO_AD_START=0.17.0`, without downgrading the current store
or changing the installed current client. Both check the default image and
selected runtime against their version/commit/digest records. The published-release run
must prove both displayed-state paths; retain code/package identity, the current
client and each selected runtime's version/commit/digest, plus each invocation's
verdict and evidence location with the gate records.

The opt-in `displayed-states` stub mode executes registered UserPromptSubmit,
Stop and PermissionRequest commands as direct children of the tracked worker,
with private controls keyed by the real SessionStart UUID. It changes neither
AD results nor state and reads no terminal text. Ending its own outstanding
permission hook triggers actual AD fallback; the real 31-second legacy aging
wait remains unchanged.

The private raw/normalized/delivery clients use the configured production
client-call budget; the whole-driver 180-second bound and hook/completion
assertions remain, with no retry send.

Test 43 uses registered hooks only, with no native input, on its harness-owned
legacy worker, then imports the installed
production normalizer without a serving startup gate or delivery-client factory.
It checks raw `idle_screen` → normalized `working` and raw `needs_intelligence`
→ normalized `check_permission` through get/status, preserving native identity,
labels, cwd, tmux name, transcript, since/request/unchanged/displayed fields and
permission requests.

Raw unfiltered list observations retain exact count/state
controls. It then executes the actual `stop --stop-bots` teardown, requiring no
serving PID and zero CSCB spawn/resume calls.

After permission fallback has reaped its hook, registered working/Stop hooks
restore waiting for teardown; `complete-1` must not wait that hook again.
Test 107 owns real native input, receipt and completed acknowledgement.

Stub launch-argument controls cover spaced/equals arguments, the supplied fresh session
ID and selected transcript root, with `Terminal capabilities:` written to the
supplied debug file only after report-in and input-loop initialization.
Resume retains session/history; no-native-argument launches keep their original
behavior. Real-stub cases cover fresh/resumed, immediate/manual, both argument
spellings and config roots, readiness order, exact receipt and retained history;
they add no legacy serving/delivery qualification.

This normalizer remains production-reachable through CLI `precheckStopBots` →
`runStartupGate`’s existing teardown exemption → `constructClient`. Serving
startup and delivery-client construction refuse 0.17.0 at the Agent Delivery
floor. Accordingly Test 43 removes unreachable legacy serving startup,
permission-poller discovery/HTTP-post and working receipt-extension expectations;
it certifies neither old-runtime serving, permission relay nor delivery. No
floor bypass or expected-refusal-as-PASS replaces those checks.

Test 42’s original explicitly Typed leg retains serving startup, the production delivery client, permission
poller and real HTTP Slack stub. The packed engine keeps `receiptWorking` true
for more than twice its ordinary receipt timeout while the screen is unchanged,
then completes on the same session’s exact delayed receipt with one text send.
Engine and poller share `createPersonaUpPredicate` with explicit connection,
bring-up and applied-key queries; intended/unknown keys are admitted/refused.

The independent stub covered leg follows the original closing assertions:
deterministic reconnect, ordinary head acceptance, exact completing AD Final
and durable-receipt binding, then registered-hook working/idle_screen checks.
Native Test 105 owns the held-copy/seed-Stop overlap; the stub makes no real
held-copy claim. Host closing-block extraction still ends through the original
`assert_no_cscb_delete`, before the separate covered setup.

The Typed leg’s raw/normalized list controls remain:

| List read | Current runtime |
|---|---|
| Raw `idle_screen` or `working` filter after unchanged screen | One `working` row with `displayed_state=idle_screen` |
| Production delivery client normalized `working` filter | One `working` row with `displayed_state=idle_screen` |
| Raw and normalized `check_permission`, unaged and aged request | One `check_permission` row |

Returned Light Rows match persona, instance, agent and expected states.
Fresh session-bound `get` checks around list observations verify working directory
and tmux name on the same durable session. Poller calls check
exact count/state/identity before production consumption. After a real server
launch, the server stops with its worker alive; a fresh tracker checks actual
HTTP posts against the production trail. Repeated ticks yield one unaged post,
one aged raw-client post and then both requests exactly once through the
normalized client, four posts total. The current subagent-request leg retains
waiting with one open unproven request, exactly one prompt across two ticks
and real denial closure.

The stub's `permission-1` → `stop` registered-hook stamp gap must be < 1000 ms,
using exact epoch-microsecond subtraction. Evidence records `stamp_gap_ms`
beside harness `gap_ms`; wall time is evidence only. The stamp interval still
includes the harness wait for AD relay-active, and polling remains 200 ms.

`displayed-state-assertions.ts` joins every expected request/trail event to one
actual HTTP response and every post back to one event. It checks all destinations,
counts, success, instance, channel, text, blocks and `args_token_like == false`,
rejecting between-leg posts and an extra-channel post planted in a copy. Host
`displayed-state-observations.test.ts` uses synthetic copies to check these
oracles; those controls supply no native runtime result.

The host suite also exercises both entrypoints' closing assertions and cleanup
recheck with malformed AD/tmux records and prohibited invocations. Its isolated
shell controls check unsafe-output withholding, safe release after scanning,
exit-status preservation, same-shell pass bookkeeping, cleanup invocation and
scratch removal, plus ordinary stderr diagnostics when capture is unset.
They execute extracted real declarations and assertion tails with inert process
discovery/teardown; they do not run scenario setup, AD, tmux or a worker.

Before this fixture creates credentials or starts processes, `displayed-states.sh`
registers `displayed_exit_checks`. After processes stop, on success and failure alike,
it scans state/logs/rotations, CLI and AD captures, start/stop and driver output,
captured diagnostics/results, Slack stub records/output, delivery records,
registered-hook records, AD trail and shim/process records with `count_token_like`;
the intentional credentials input file is excluded. Every Slack API record must
explicitly carry `args_token_like == false`; a missing/true flag or invalid JSON
fails without printing the record or matched value.

Setup also points the optional `SCENARIO_SHIM_DIAGNOSTICS` path at
`SCENARIO_ROOT/displayed-closing.err`. The shim-record reader and offending-record
reporter append raw malformed/prohibited records there for both the initial
closing assertions and the cleanup recheck; safe failure summaries still print
immediately. All three initial assertions retain their same-shell pass bookkeeping,
and cleanup retains its trap and exit-status handling.

`recorded: displayed-state` lines retain projections, hook identities, receipt
proof, filter controls and measured counts. After the complete output scan
(including `displayed-closing.err`) and API metadata check pass, the helper prints
a leak-check line naming the scenario exit status, releases the closing capture
to stderr, then releases driver stdout/stderr to the runner log.

A leak-check failure withholds both raw closing diagnostics and driver evidence;
these scenarios also set `SCENARIO_LOG_TAIL_LINES=0` to withhold generic failure
evidence, leaving publication to their checked exit hook. The driver's exit
handler captures diagnostics on assertion failure or timeout too; all temporary
captures are removed with the scenario root by existing cleanup.

Setup or read/post errors cannot count as expected negative controls. These controls
measure compatibility assertion sensitivity, not a historical before-fix run.
Historical b.iy3 regressions and the earlier AD runtime observation live in the
Bug's artifacts. Require both scenarios in `/ci`; syntax and isolated unit
passes alone do not establish runtime behavior.

### Scenario helper

#### Shared-channel and Thread Memory helpers

`tests/test-helpers/thread-memory-backlog.ts` exports `makeBacklogMemory` for
SR-9.11 regressions. It composes the production queue, Thread Memory, shared
authority, seal and measurement writer on one injected clock, with separate
filesystem controls.

`backlog()` holds a real queue acceptance at fsync;
`completion()` waits for the compaction observer, and `backlogWaitCount()`
tracks live clear subscriptions.

`image()` supplies expected serialized bytes;
`close()` releases holds and drains writers, timers and measurements.

`lib/scenario.sh` fences production-state readers and request publication to scenario scratch with `require_scenario_state [step]`. These helpers read committed evidence or submit the normal operator request; none repairs a running authority. The following argument lists are positional; `key` is a persona key, `label` a stub token label, and optional arguments use brackets. Tests 29 and 31 compose delivery/own-post cases; Test 40, Test 44, all membership groups and recovery tests 46/65/66/67 share the queue, recovery and population evidence adapters. Direct users are visible beside each call in `tests/integration/`; wrappers retain the same evidence contracts. Unit own-post suites, including `tests/own-post.test.ts`, use `makeOwnPostHarness` for real composition, captured reads, controlled publication and startup/replay with caller-owned membership/queue boundaries; its options and snapshot surfaces are documented once in [Factory Functions](../docs/testing-guide.md#factory-functions).

| Helper and arguments | Result or action |
|---|---|
| `configuration_record_matches config record [reviewed\|applied]` | Production-valid authority and exact reviewed bytes; applied also compares resolved settings. |
| `configuration_applied_value config record setting`, `configuration_applied_is config record setting expected` | Project/compare applied `port` (safe integer), `resume_enabled` and `stop_hook_bootstrap` (booleans), `channel_mode` (`strict`/`open`), or `messages_waiting_grace_period` (finite non-negative seconds, including fractions), independently of pending edits. |
| `configuration_request id action [arguments…]` | Publish an operator request and await that exact generation or cancellation; confirmation remains a separate rename. |
| `configuration_application_preserved config before after` | Compare applied facts while permitting request/review history to advance. |
| `wait_membership_complete persona`, `wait_membership_rescan persona label push-seq` | Await authenticated inventory, or a first-page request after the live event followed by completion, bounded at 30 s. |
| `scenario_id kind name`, `scenario_ts`, `scenario_text suffix` | Deterministic per-test Slack ID, retained unique event timestamp, or tagged text. Retain a timestamp for paired events. |
| `scenario_mention_text user [text]`, `scenario_broadcast_text here\|channel text` | Build mention/Broadcast content. |
| `slack_message_event channel text ts [user] [kind]`, `slack_mention_event channel text ts [user]` | Build message or app-mention JSON; an empty kind omits channel_type. |
| `slack_reply_event channel root text ts [user] [parent-user]` | Build a reply with its real Thread Root. |
| `slack_push_message label channel text ts [user] [kind] [envelope]`, `slack_push_mention label channel text ts [user] [envelope]` | Send the corresponding built event through Socket Mode. |
| `slack_push_broadcast label channel here\|channel text ts [envelope]`, `slack_push_reply label channel root text ts [user] [parent-user] [envelope]` | Send Broadcast or reply. |
| `slack_push_own_reply label channel root text ts [envelope]`, `slack_push_other_bot label channel text ts [envelope]` | Own-parent reply, or independently identified bot message. |
| `slack_push_edit label channel ts text edited-ts [envelope]`, `slack_push_delete label channel ts event-ts [envelope]` | Send change/deletion events without inventing a delivered message. |
| `slack_push_reaction label channel message-ts emoji event-ts` | Send reaction_added from the deterministic `scenario_id U human` user. |
| `slack_push_dm label channel text ts`, `slack_push_group_dm label channel text ts` | Send `im` or `mpim`. |
| `slack_membership_event type label channel ts [user]` | Build `member_joined_channel` or `channel_left`. `user` is `self` (default: the label’s bot user), `other` (the deterministic other-member user) or an explicit user ID; channel kind is `G` for a `G…` ID and `C` otherwise. |
| `slack_push_member_joined label channel ts [user]`, `slack_push_channel_left label channel ts [user]` | Send the built membership event with the same `self`/`other`/explicit user selection and derived channel kind. |
| `slack_push_membership_ids type label channel ts`, `slack_push_event_ids label event-json` | Return envelope ID and event ID, tab-separated, so durable live-event application can be matched exactly. |
| `scenario_attachment name`, `scenario_stub_name user\|channel id` | Fake attachment metadata/expected attributes, or deterministic resolved name. |
| `slack_attachment_event kind channel root text ts user fixture-json`, `slack_push_attachment label kind channel root text ts user fixture-json` | Add the fixture’s Slack file metadata to a message/mention/reply, then optionally push. |
| `slack_recorded_button label channel message-ts action`, `slack_push_button label channel message-ts action user` | Read and click an observed permission button through the stub. |
| `shared_stub_permission action [arguments…]`, `shared_stub_permission_setup workdir`, `shared_stub_notice_setup workdir` | Install/control the fixture’s real permission/notice path; arguments follow shared-stub-permission.ts. `receipt` observes one exact Message before returning `covered`/`wake_ended` JSON, counting covered partial receipts separately from wake Stops. For hook-file errors in covered MANUAL receipt submission’s `held()`, only `readStubHooks` read-instability retries on the next 100 ms poll within the same 20-second bound; other hook-file errors and queue, audit or pairing errors still fail. The separate submission and registered-hook observation AD `get` reads use the bounded `ErrStoreBusy` retries in [Asynchronous AD recovery assertions](../docs/testing-guide.md#asynchronous-ad-recovery-assertions). Masked failure metadata adds `held_read` (`hooks`, `queue`, `audit`, `pair`) and a cumulative `read_instability` count, without raw contents/paths/hashes; see [Manual stub receipts](../docs/testing-guide.md#manual-stub-receipts-and-test-29-evidence). |
| `shared_stub_receipt_wake workdir key` | Sequentially observe each Message release before appending the next control; continue only for covered partial receipts, return on `wake_ended:true` and reject invalid completion output. The image guard and receipt observer's per-release scratch-path validation apply, retaining the shared/container HOME and AD store. Recovery and Test 47 receipt wrappers use this before reconnect/drain; use an individual `receipt` call for one bound Message. |
| `shared_stub_notice end\|ended\|resume [arguments…]` | Drive a notice lifecycle through the fixture, under scratch state. |
| `slack_post_mark`, `slack_successful_post label channel after-seq text…` | Last complete record sequence, or the observed successful post. |
| `slack_wait_successful_post label channel after-seq text…`, `slack_wait_messages_waiting label channel after-seq name key count` | Await successful post evidence; never infer posting from an attempted call. |
| `slack_push_observed_post receiver sender channel post-seq [envelope]` | Echo one successful post as its actual author. |
| `shared_queue_snapshot output key [prior-snapshot…]` | Atomically write production-parsed queue evidence outside live state. |
| `shared_queue_receipts key originals [prior-snapshot…]`, `shared_wait_queue_drained key originals [prior-snapshot…]` | Exact native receipts and progress; the wait uses the delivery idle/overall watchdogs. |
| `shared_thread_joins key [channel stamp-json]`, `shared_queue_joins_saved key snapshot…` | Read saved joins or assert every carried queue join is durable. |
| `shared_own_post_records key`, `shared_own_post_state key operation channel stamp state`, `shared_wait_own_post_state key operation channel stamp state` | Production-parsed own-post evidence; state is unresolved/joined/none. The wait shares one deadline across bounded reads. |
| `shared_dedupe_preserved key before-snapshot` | Keys/allocation remain after compaction. |
| `shared_delivery_expectation key name source channel-or-sender …`, `shared_assert_accounting [--per-server-run] expectations log key snapshot…` | Build independent expected identities and reconcile exact accepted/received/delivered counts, with optional server-run boundaries. |
| `shared_expected_parts text ts user user-name channel channel-name via root attachment`, `shared_assert_content key log snapshot channel ts text parts attachment` | Build exact expected tags and verify stored/receipted content. |
| `shared_injected_expected_parts text retained-ts sender`, `shared_assert_injected_content key log snapshot source sender ts text parts` | The same exact check for cron/interject, with no Slack attributes. |
| `shared_cron_identity crontable prompt-path` | Retained injected identity from the schedule as written. |
| `configuration_recovery_request id damaged retained-request [replacement]` | Preserve exact recovery request bytes outside live state, then publish normally. |
| `shared_recovery_pending retained-request preview`, `shared_recovery_consumed retained-request preview` | Observe the request’s pending or durably consumed reviewed recovery. |
| `shared_persona_facts key [channel]`, `shared_membership_event key event-id` | Safe production-parsed shared state or exact membership history record. |
| `scenario_attempt_id name`, `attempt_args id channel delivery [assignment\|retry]` | Retain logical attempt identity and immutable binding. |
| `stub_session_submit dir tool args [keep\|lose]`, `stub_session_group dir tool args keep-or-lose …` | Submit one call or one atomic concurrent group; print request IDs. |
| `stub_session_result dir id [seconds]`, `stub_session_call_lost dir tool args`, `stub_session_sessions dir` | Await a result, prove response loss after headers, or read session observations. |
| `scenario_attempt_call dir args [keep\|lose]`, `scenario_attempt_group dir args…` | Call set_channel_delivery through its installed name, singly or concurrently. |
| `expect_attempt step dir args key effective [new\|retry] [is-error]` | Compare the actual text with retained outcome/current-fact builders. |
| `shared_channel_saved key channel`, `shared_channel_effective key channel eligible-or-reason`, `shared_thread_since key channel` | Shared saved/effective choice or Thread Hybrid Since marker. |
| `shared_thread_created key`, `shared_thread_file key`, `shared_queue_items key`, `shared_queued_count key channel ts [via]` | Created marker, journal existence, parsed items or matching count. |
| `shared_attempt_order key [channel]`, `shared_attempt_applications key [channel]` | Applied logical-attempt order or count. |

The stub controls below are used by these scenarios and by the real-thread and population/fault scripts. Call `slack_stub_controls` once before patching controls; replacing a whole control resets fault counters, while staging only inventory preserves them. Use fake suffixes only and never print the private control snapshot.

| Helper and arguments | Control or evidence |
|---|---|
| `slack_stub_control_seed path label fake-suffix …`, `slack_stub_controls path`, `slack_stub_identity label field` | Seed explicit identities/empty membership, install a control, or read user_id/bot_id/team_id/app_id. |
| `slack_stub_redeliver label envelope-id [attempt] [reason]`, `slack_stub_push_installation label event-json identity-label` | Replay the exact envelope or send explicit issuing-installation metadata. |
| `slack_stub_close_socket label [refuse-count]` | Close that label’s sockets and refuse its next N opens. |
| `slack_stub_inventory_body next channel-spec…`, `slack_stub_inventory_page label cursor next channel-spec…` | Build/install a raw page. A channel spec is `id/public-or-private/internal-or-external/member-or-nonmember-or-omit`. |
| `slack_stub_inventory_pages label cursor final page-size channel-spec…`, `slack_stub_inventory_clear label`, `slack_stub_inventory_stage label page-size-or-memberships channel…` | Install/clear pages, or change only inventory with a recorded sequence while preserving fault counters. |
| `slack_stub_fault label method outcome [field=value…]`, `slack_stub_inventory_fault label cursor outcome [field=value…]` | Ordered matching fault, or users.conversations fault. Selectors: cursor/channel/user/thread_ts; counters after/times; retry_after/delay_ms/error/body/performed set the answer. |
| `slack_stub_post_lost label channel performed [field=value…]`, `slack_stub_post_fail label channel error-or-rate_limit [field=value…]` | Explicit uncertain post outcome, or refusal/rate limit. |
| `slack_stub_history_fault label history-or-replies outcome [field=value…]`, `slack_stub_faults_clear label`, `slack_stub_history page-size`, `slack_stub_history_seed channel message-json` | Fault/clear/read-history controls and deterministic seed messages. |
| `slack_stub_records event [field=value…]`, `slack_stub_record_count event [field=value…]`, `slack_stub_record_field field event [field=value…]` | Complete JSONL records, count or last matching field; only a partial final line is ignored. |
| `slack_stub_control_fired event [field=value…]` | Require an actual control firing; absence fails immediately, so poll with a nonfatal record predicate first. |
| `slack_ack_count envelope`, `slack_wait_one_ack envelope [seconds]`, `slack_expect_no_ack envelope seconds`, `slack_envelope_times envelope` | Exact one-push evidence, bounded ACK checks and push/ACK monotonic times. Missing evidence cannot pass as zero ACKs. |

`stub-mcp-session.ts` requests support `group` (submit the whole group in one append), `lose_response` (cancel after headers), and a two-call `_stub_session` pair (`stale`, `replacement`) removed before tools see arguments. Results retain `id`, `session_id`, text/error and loss status; session records retain connection observations. A lost response proves no application outcome: inspect the authority and retry the retained attempt. Test 29 and shared-channel recovery use these controls; the replacement control exercises server-side admission without giving two sessions authority.

Test 0 also launches this fixture with `--early-call <id>` to submit one
prewritten request immediately after initialize. Only client-side tool POST
submission is ordered before roots release, independently of the original
result; there is no server-side arrival acknowledgment.

For 2a, the leg cannot
fail on fixed code, but may not reach the race on a reverted build. The
deterministic regression is `tests/server.test.ts`, describe
`native reconnect mapping (b.a4b)`, over the real SDK with a protocol fence.

The default client still waits for roots before tools, and `connected` still
means roots accepted. Session records retain initialized/submitted/roots
release/acceptance/completion/disposal observations.

Test 0 checks one original
reply and exactly one post under the matched persona token, exact unmatched
refusal with no post or authority/attempt write, and native registration
canceling a real disconnect's pending backoff before its due time. It watches
through the old due time with resumed health reads and no restart work.

This
uses SDK clients and fake Slack, with no model. Test 0 has no open-mode eligible
membership fixture for an early `set_channel_delivery`; unit coverage owns
that separate tool path.

`lib/real-scenario.sh` supplies Test 32’s `real_thread_personas strict-or-open` (two personas, 100,000 joined threads), `real_seed_threads` (before start), `real_thread_workload` (root plus 20 prepared samples), `real_thread_root`, `real_thread_reply n`, `real_thread_writer_start`, `real_thread_concurrent_work n` and `real_thread_membership_write n`. Open-mode writes run through beta’s MCP session; strict-mode writes are beta’s live leave/rejoin events and wait for their own durable event application and settled rescan. `real_thread_now_ms` is monotonic; `real_thread_epoch_ms` shares queue wall time. `real_assert_thread_latency` judges the thread samples, including delayed and hung names, through sr8-evidence.ts. `real_report [arguments…]` captures native usage/receipt evidence, `real_finish` runs the closing safety assertions, and `real_drop_mcp` calls the enabled test endpoint. These helpers make no host agent or Slack calls.

`tests/test-helpers/thread-populations.ts` defines deterministic populations, channel cycles and independently expected burst identities; `tests/integration/fixtures/sr8-evidence.ts` exposes their image commands and verdicts. The source audit permits only `tests/test-helpers/thread-memory.ts`, `tests/test-helpers/shared-channels.ts` and `tests/integration/fixtures/sr8-evidence.ts` to load the src-free population module; unit suites and shell scripts never load it directly. Unit fixtures select named `SHARED_CHANNEL_IDS` or explicit `channelPopulation(count, offset?)` inputs (delegating to the single `populationChannels` builder, preserving count, zero default offset, padded IDs, order/shape and delivery-cycle phase relative to local `i`), and use production membership writers with shared event/time inputs; their canonical contracts are in [Operator review fixtures and diagnostics](../docs/testing-guide.md#operator-review-fixtures-and-diagnostics) and [Membership fixtures and evidence](../docs/testing-guide.md#membership-fixtures-and-evidence). These unit helpers do not make scenario/image commands host entry points.

The SR-8 fixture CLI accepts `sr8-evidence.ts windows <scenario> <mode> <population> <recipients> <ad-calls.tsv> <empty-windows.tsv> <active-windows.tsv> [<turn-end-windows.tsv>]`. The optional fourth evidence file uses the same `instance-id TAB start-seconds TAB end-seconds` rows as the other windows, one per measured persona, from AD's final `state_changed_at` through empty-window start. It adds an `n3-turn-end` result limiting counted `get` calls to at most one per persona; those calls still count toward N3's sliding rate limit. Turn-end windows must be inside the active windows and end at the idle boundary; every empty window still requires `empty_calls=0`. Test 32 supplies this file. See the [SR-8 N3 measurement rule](../docs/testing-guide.md#thread-memory-performance-runs).

Test 45/shared membership accounting and fault-check print unmatched-item
diagnostics only on non-pass accounting/store evidence: at most 20 fixed-field
rows plus total/printed counts, excluding intentionally dropped planned items.
Rows contain persona index/key, ordinal, phase, kind, matches and store
`yes/no/unknown`; zero matches add compact/reminder accepted and
sent/delivered/reply-reminder counts, never message text.

For two or more matches, the row adds up to four queue-ordered descriptions
of form (`compact-key`/`full`), safe nonnegative seq or `unknown`, received
`same`/`diff` relative to the first match, delivered-field presence `yes`/`no`
and allowlisted hold-on/state values or `none`. Extra matches add
`matches_omitted=<count>`; no message content or raw item identity/timestamp
is added, and the existing generated persona key stays in the base prefix.

Zero-match extras, one-match silence, the 20-row cap, total/printed summary
and formatter are unchanged. The matcher normalizes consistent full/compact
pairs as described below; diagnostic descriptions do not replace verdicts.

The SR-8 item matcher counts a full accepted channel/ts match or an accepted
`compact: "key"` row with the item's exact `key.chat_id`/`key.ts`, a nonnegative
safe-integer seq and finite timestamps with `delivered_at >= received_at`.
CSCB compacts a delivered item into its documented duplicate-suppression form.

Exactly one consistent acceptance seq is required per item after normalization;
a store row is still required by that seq. Exactly one full and one compact-key
form merge only when their safe nonnegative seq, item channel/ts identity and
`received_at` agree, with finite compact delivery at or after receipt; the
merged observation keeps full hold/text/source and compact key/delivery
metadata without mutating either input.

Distinct seqs, duplicate forms, conflicting keys/receive times and reversed
compact delivery fail the exactly-one checks; a valid form cannot hide a
corrupt second compact seq. Held-admission and held-resolution current/prior
queue unions use this same normalization, retaining the seq-bound post-hold
store and timed resolution requirements.

Allocation and reminder records never count. Withheld and dropped checks use
the same matcher and still reject any acceptance, including a merged pair.

Non-pass retention copies reduced queues into the next free
`${TEST_NAME}.sh.sr8-failure-<n>.jsonl` slot in `/test-results`, `n` from 1
through 64, beside measurement evidence; success retains none. Existing files,
directories and links occupy slots, and exclusive creation prevents overwrite.
Each copy prints one fixed manifest line; exhaustion prints its fixed line
once and stops copying:

```text
recorded: sr8 diag diagnostic=failure-copy slot=<n> case=<kind> content=queue key=<key>
recorded: sr8 diag diagnostic=failure-copy-exhausted
```

`results-ownership` accepts only numbered regular queue files for assigned
burst-driver scripts, alongside their separate 64 measurement slots.
The raw-evidence token gate must pass before reduction and the reduced JSONL
token gate before copying.

Queue reduction keeps only allowlisted non-content fields, with `compact`
limited to `key` or `allocation`. An accepted compact-key row retains nested
`key.chat_id`/`key.ts` together only for exactly one matching same-persona
channel/ts triple in the existing fault plan; unavailable, malformed,
foreign-keyed, empty, duplicate or mismatched plans omit the pair.

The queue field allowlist, plan input and deterministic
`ci-timing-regressions.test.ts` controls are in
[Membership fixtures and evidence](../docs/testing-guide.md#membership-fixtures-and-evidence).
Retention supplies diagnosis and changes no verdicts, samples or limits.

`tests/test-helpers/shared-channel-upgrade.ts` provides `writeUpgradeFixtures`, `materializeUpgradeCase` and `runUpgradeCaseCommand`; `bun tests/test-helpers/shared-channel-upgrade.ts write` regenerates the committed fixture tree and manifest. Each case has `reference-0.18.0/`, `new-baseline/` and `pending-edits/`; manifest.json records variants, expected load/refusal, target paths, modes, times, identity/channel dispositions and pending edits.

Materialization confines paths to scratch, expands home-relative paths and supplies scenario settings/names.

CLI stored-choice checks copy the unchanged `declarative-choices-and-queues/reference-0.18.0/channel-delivery.json` bytes through the shared fixture directory constants; malformed cases alter those copied bytes. Test 47 drives the manual upgrade cases; Test 40 uses the preserved 0.18.0 reference for downgrade and checks that Thread Memory remains untouched.


`tests/integration/lib/scenario.sh` is sourced by Test 0 and Tests 5
onwards; its header comment is the full function list. Its first step is the
image-marker check (see Image marker). It has two modes, chosen by the
script's name:

- fmk mode, for every script whose `TEST_NAME` carries `-fmk-` (Test 0 and
  the fmk scenarios): the script gets its own HOME, agent-director install and
  store, and tmux server, all under `SCENARIO_ROOT`, with the agent-director
  shim in front of the binary (see fmk mode below);
- shared mode, for every other script (Tests 5 to 12 and Tests 29 and 50): HOME, PATH, the
  agent-director store and the tmux server stay the container's, as the
  scripts found them, and no shim is installed.

Sourcing it, in both modes:

- exports `CSCB_PKG_DIR`, the installed package under test
  (`$SCENARIO_REPO/node_modules/claude-slack-channel-bots`), which the value
  printer and the drivers read;
- makes a scratch root (`SCENARIO_ROOT`, `mktemp -d` under `/tmp`) and a
  first state dir under it, exported as `SLACK_STATE_DIR`, so a scenario never
  touches `~/.config/claude-slack-channel-bots/` or another script's state, and its first
  `start` finds no `config.json.last-applied`;
- picks a free loopback port (`SCENARIO_PORT`, 20000 to 29999, never 3100,
  which Tests 1 to 3's server keeps) for the scenario's config to name;
- sets `SCENARIO_TAG` (`t<N>` from the script name). In shared mode, build
  persona names from it (`${SCENARIO_TAG}_alpha`), so no two shared-mode
  scripts share a persona key in the container's one agent-director store;
- installs an EXIT trap that, in fmk mode, first sets the tmux shim back to
  `log`; stops every server the scenario started (with `--stop-bots` after a
  live start), kills every process registered with `track_pid`, in fmk mode
  stops every recorded bot server still running and the scenario's tmux server
  (a kill-server on every tmux socket under `SCENARIO_ROOT`, then SIGKILL for
  any of its tmux processes left; one still running fails the run) and runs
  the closing enforcement (see Closing assertions); then runs the `on_exit`
  hooks, emits bounded masked failure evidence when the script failed unless
  `SCENARIO_LOG_TAIL_LINES=0`, and
  removes the scratch root.

Failure evidence. After exit and failure hooks, before deleting the root,
`fixtures/failure-evidence.ts` writes delimited log blocks to the failing
script's stderr unless `SCENARIO_LOG_TAIL_LINES=0`. Passing scripts add nothing;
collection never changes the script's exit status.

`SCENARIO_LOG_TAIL_LINES` defaults to 40: 0 withholds the generic collector,
and any other value enables it without changing its byte/line bounds below.
The number remains the tail length for Test 49's checked publish hook, which
uses `tail -n`; it does not set a tail length for the generic collector.
Displayed-state scenarios and Tests 74–77 use 0 and publish their own evidence
through checked exit hooks.

With stderr still connected to the runner, blocks stay in its existing
`<script>.log` in `/ci` shard results; scheduler lanes copy that directory to
`/out/runner/shard-1/` and print failed-script logs into the job's `run.log`.
No scenario-root archive, new result file or ownership entry is created.

When a scenario redirects stderr into a private capture, cleanup writes there
instead, so generic collector blocks do not reach the runner log automatically.
Its checked exit hook controls publication; a capture published before the
collector runs does not include those later blocks and is deleted with the root.

- Each distinct registered state directory shares a 4 MiB recent-byte read
  allowance across `server.log` and numeric `server.log.1`, `.2`, … rotations,
  current generation first, then rotations in ascending numeric order.
  A partially selected file contributes its tail, with the boundary line
  conservatively withheld even if the cut happens to fall on a line boundary.
- The original `agent-director-shim.log`, the explicitly supplied scenario
  AD root's `ad-trail.jsonl`, and that original shim's `.ends` sidecar each
  have their own 4 MiB recent-byte allowance and fixed-label blocks. The
  current registered `SLACK_STATE_DIR` has first priority, then that shim,
  trail and sidecar, then the other registered states in reverse registration order. Without
  a registered current state, the newest registered state goes first.
- All emitted blocks together are capped at 16 MiB per failed script,
  including framing, indentation and markers. These windows cannot promise
  arbitrarily old history, and the script cap can omit older states.
- Only complete UTF-8 lines up to 64 KiB including their newline are emitted;
  the redacted line is checked against the same bound. Oversized, invalid,
  unterminated or cut boundary lines are withheld whole. Explicit truncation,
  skip and incomplete markers report omitted bytes/generations, unsafe or
  unavailable sources and collector failure.

The collector reads only regular, single-link log files through no-follow
directory/file descriptors beneath `SCENARIO_ROOT`; it reads no credentials
or configuration files and exports no environment. The shared
`tests/real-agent/real-debug-log.ts` masker withholds credential-header lines
and masks token-shaped text, HTTP/WebSocket URLs and inherited secret-named
environment values before output. Missing or unsafe sources never fall back
to raw tails; startup/runtime stderr is suppressed and collector failure
prints a fixed incomplete marker.

This is diagnostic-only evidence, independent of the heavy runner's private
evidence retention and native-debug metadata. Host-safe controls in
`integration/failure-evidence.test.ts` exercise the actual cleanup trap with
inert stop helpers and bounded child deadlines.

fmk mode. Sourcing also:

- exports HOME as `SCENARIO_HOME` (`$SCENARIO_ROOT/home`), so no step reads
  or writes the container user's own agent-director install or store;
- exports `TMUX_TMPDIR` as `$SCENARIO_ROOT/tmux` and unsets `TMUX` and
  `TMUX_PANE`, so every tmux client the scenario's processes start talks to
  the scenario's own tmux server;
- exports a PATH that starts with the scenario's bin directory
  (`SCENARIO_BIN`), where `claude` is a copy of `fixtures/stub-claude.sh`,
  with a copy of `fixtures/stub-mcp-session.ts` beside it and the stub's mode
  selections and dialog delay settings, and a lingering stub's marker (see The stub worker), followed by the container's PATH without every directory that holds an
  `agent-director` (the image's default agent-director directory among them)
  and without relative or empty entries. bun's directory stays. No process of
  the scenario finds an agent-director on PATH: the client finds the scenario
  HOME's install at the path for that fixture's stage: under
  `$HOME/.agent-director` during pre-0.12 seeding, and
  `$HOME/.config/agent-director` after the release installer migrates it;
- installs agent-director into the scenario HOME behind the shim. By default
  that is the release: `install_ad_release` runs the release's `install.sh`
  (from agent-director's tree at the release tag, in the image) in the
  scenario HOME with `--binary <the image's release binary> --admin-binary
  <the image's release agent-director-admin> --no-symlink --no-hooks`, stdin
  from `/dev/null`. A 0.18.0 or later release also gets
  `--journal-maintenance-window --journal-roots-complete --journal-backup
  <a new directory under SCENARIO_ROOT>`, which it needs to cross a store
  below schema v16 and ignores otherwise; 0.17.x refuses them. A crossing
  install refuses while any agent-director process runs, so a script stops
  its servers and workers before it. The install puts the binary at the standard path, the operator
  tool agent-director-admin at the admin path
  (`$HOME/.config/agent-director/admin/agent-director-admin`) and makes the HOME's
  store with its store id, then re-shims both. It checks the runtime version,
  commit and binary hash before and after installation, plus the staged
  installer and staged/installed admin hashes. A script that sets
  `SCENARIO_AD_START=0.10.0` before its source line starts on agent-director
  0.10.0 instead: `install_ad_010` copies 0.10.0's binary to its old install
  path behind the shim, with no `install.sh` run, no agent-director-admin and
  no store yet. Only the real release installer transitions that fixture to
  the current layout and contract. `SCENARIO_AD_START=0.17.0` instead selects
  `install_ad_legacy_displayed`, which installs the separately verified
  legacy displayed-state fixture only into a fresh agent-director directory,
  using this scenario's isolated HOME, store and tmux socket. The default
  `release` selects the image's recorded runtime (committed base 0.22.0;
  candidate overlay when one is given); a shared-mode script that sets
  `SCENARIO_AD_START` fails. Current-package candidate legs use the matching candidate
  client; package/lock pins are 0.22.0. Test 20 separately installs verified
  real 0.18.8 in a fresh HOME/store for its floor refusal without changing that client;
- writes no agent-director `config.toml`, so agent-director runs on its
  default settings. Scenarios 10, 20 (Test 23) and 24 (Test 26) are the exceptions: they
  write a `[tmux]` table with `write_ad_settings` (see Harness agent-director
  calls and store helpers below). Test 0 writes one too, after its re-fire
  legs (see Layout). Tests 42 and 43 write `[state]` timeouts for their
  version-specific displayed-state observations;
- once `SCENARIO_PORT` is picked, writes `$HOME/.claude/slack-mcp.json`
  (`write_mcp_config`), naming the bot server's MCP URL on that port, the
  `mcp_config_path` a persona config defaults to, so the stub's MCP session
  reaches the scenario's server;
- installs the tmux shim for the scenario's CSCB processes, in `log` mode, and
  starts the CSCB process record (see The tmux shim and CSCB processes below).

Keep HOME, `TMUX_TMPDIR` and PATH as sourcing set them. Sourcing also sets
`SCENARIO_REAL_TMUX` (the real tmux, resolved before PATH changed, which the
trap stops the server with), `SCENARIO_AD_ROOT` (the install root for the
fixture's stage), `SCENARIO_AD_BIN` (that stage's binary path, which
holds the shim), `SCENARIO_AD_SHIM_LOG` (the agent-director shim's log),
`SCENARIO_TMUX_SHIM_LOG` (the tmux shim's log), `SCENARIO_CSCB_RECORD` (the
record) and `SCENARIO_SHELL_CMDLINE` (the script's own command line).
Helpers use the recorded fixture contract and rebind the install root when
a harness self-check changes HOME, so its paths follow that scratch fixture.
Below, the standard path means the path for the fixture's stage.

The agent-director shim (`fixtures/agent-director-shim.sh`):

- sits at the standard path as a regular file (the client takes the standard
  path first and follows symlinks, so a symlink there would bypass it), with
  the real binary beside it as `agent-director.real`; the same file fronts
  agent-director-admin at the admin path, with its binary beside it as
  `agent-director-admin.real`;
- appends one `call` line per invocation with the timestamp (seconds since
  the epoch, six decimals), shim PID, argv, parent PID and parent command
  line. If that write fails, the shim runs nothing and exits 70.
- normally execs the real binary, preserving PID, argv, standard streams
  and exit status. Only on this path does AD's `caller_pid` match the
  logged shim PID.
- waits for the AD child on [Test 78](#serving-codex-bot-test-78)
  `send-keys` calls, forwarding argv, standard streams and exit status.
  Match each `.send-exits` entry by call start time, shim PID and parent
  PID. A missing entry fails final verification.
- also waits for the first forced resume when the driver requests capture.
  AD writes stdout and stderr to separate private files. At AD exit the
  shim copies each file to its original stream and returns AD's status.
  This lets the client reach EOF while the resumed session is still alive.
- reads no environment variable (the client's version probe runs it with cwd
  `/` and a scrubbed environment): it finds the real binary and its log from
  its own path;
- logs to `agent-director-shim.log` beside the real binary
  (`SCENARIO_AD_SHIM_LOG`; run as agent-director-admin it logs to that same
  file, so one log holds every call of either binary), in one line format of six TAB-separated fields,
  stated in the shim's header and nowhere else. A reader of invocations takes
  only the lines whose first field is `call`; the other kinds are `fault` and
  `stop` (reserved for `stub-claude.sh`). Every verb reaching the normal exec
  path is eligible for asynchronous exit observation, including input and
  reconnect calls; optional end records use the separate `.ends` sidecar.

  A scenario that creates the opt-in `.errors` sidecar (Test 72) also gets
  each `get`'s native AD error name there, never its description, and when
  that answer ended.
  Every install, re-shim, swap, hide and
  restore moves only the shim and the binary, so the shim log keeps every line;
- carries a marker line. `check_ad_shim` fails unless the standard path holds
  a regular, executable file (not a symlink) carrying it, with an executable
  binary beside it that is not the shim; every install, re-shim, swap and
  restore runs it after its change. `check_ad_admin_shim` makes the same
  check at the admin path.

An end record is a process-exit upper bound sampled after pidfd-confirmed death,
not an AD success result. Match its original physical call byte offset, PID,
server PPID and exact start; absent/invalid/partial evidence, failed observation
and early synthetic returns leave completion unknown. The observer preserves
native argv, IO and exit status, and adds no main-log kind or AD call.

`round11-repairs.test.ts` runs the real unmodified shim, selector and pidfd
observer against an owned inert `.real` executable: send-keys/resume stay
outstanding while alive and settle only with an exact post-exit end record.
Unavailable observation stays unknown after exit; the PID-namespace offset seam
supplies only the owned log size, never an end record or exit verdict.
Selector controls cover all 22 supplied callable verbs, admin verbs and uncertain
syntax in 31 cases; these host controls provide no native runtime qualification.

Test 0's image-only self-check requires a live observer, no premature end and
exact post-death pairs for `version`, `send-keys`, `resume`, `spawn`, `read-pane`
and `get-many`. Existing IO/status/PID/FD/cleanup controls remain; process exit
does not establish application success or change Test 21's C/E expectations.

Hook commands name the executable behind the shim: `.real` on older AD
releases, or `versions/<id>/agent-director` on AD 0.19.0 and later. These
hook calls bypass the shim. The stub maps a versioned hook path back to the
install's `bin/agent-director-shim.log` when writing its `stop` lines.

Each change to the install goes through one helper:

- `install_ad_shim` puts the binary installed at the standard path behind the
  shim: it copies the binary to `agent-director.real`, then renames the shim
  over the standard path. A link is accepted only when `realpath -e` resolves
  to a regular executable of the same basename inside the scenario's
  `<resolved AD root>/versions/<64 lowercase hex>/` directory and the target
  is not the shim. The `.real` copy stays a regular file; the versioned
  target, `current` and layout metadata are only read. Missing, dangling,
  out-of-layout and shim links fail with a reason and keep their entry;
  an entry already holding the shim also fails. `install_ad_admin_shim`
  does the same at the admin path.
- `install.sh` leaves a regular binary or a versioned link at each entry, so
  every `install.sh` run is followed by `reshim_ad`, which puts the shim back
  at the standard path, and at the admin path when agent-director-admin is
  installed, and re-checks it, refusing a dangling admin link too.
  `install_ad_release` does this itself; a
  runbook step that runs its own install command calls `reshim_ad` after it. Test 0's
  `versioned_reshim` leg builds a private versioned runtime/admin fixture
  from the image's release artifacts, so both the 0.22.0 base and candidate
  images exercise re-shimming this layout.
- `swap_ad_binary <release|0.10.0|<abs-path>>` replaces only the binary behind
  the shim at the standard path (the release's, 0.10.0's, or a stand-in
  file), checking the shim before and after; agent-director-admin stays as
  installed. An old binary swapped into a migrated fixture exercises CSCB's
  version-floor refusal; it never downgrades the store or changes its layout
  or recorded contract.
- `hide_ad_install` and `restore_ad_install` are the one exception, for
  scenario 8's not-found step: hide moves the shim and the binary aside
  together (to `$SCENARIO_ROOT/ad-aside`), leaving no file at the standard
  path; restore moves both back, the binary first, then runs `check_ad_shim`.
  A move that fails halfway is rolled back and the step fails saying so.
- `install_ad_stand_in <version|unparseable> <reject|pass> [<step>]` and
  `restore_ad_install_with_stand_in <version|unparseable> <reject|pass>
  [<step>]` are harness additions for scenario 8 (`install_ad_stand_in` for
  scenario 23 too). Each puts
  `fixtures/ad-version-stand-in.sh` behind the shim, after writing the
  stand-in's settings beside the binary path
  (`agent-director.real.settings`): what its `version` reports (`<version>`,
  or for `unparseable` a line no client parses), whether `--reuse-finished`
  is turned into a flag the release does not define (`reject`) or passed on
  (`pass`), and the image's release binary (`SCENARIO_RELEASE_BIN`, never
  found through PATH) that every other call is handed to. The settings
  write refuses a bin directory that is not under `SCENARIO_ROOT` or
  resolves (by `realpath -e`) outside it.
  `install_ad_stand_in` places the stand-in through `swap_ad_binary`.
  `restore_ad_install_with_stand_in`, after `hide_ad_install`, puts the
  stand-in at `agent-director.real`, then moves the hidden shim back and
  removes the hidden binary; when the shim cannot move, the stand-in is
  removed again and the install stays hidden. Both end with `check_ad_shim`
  and a check that the stand-in, with its settings, is behind the shim. The
  stand-in reads no environment variable; its header states the settings
  format.

The list-refusing stand-in (`fixtures/agent-director-list-refusing.sh`; a
harness addition) is the stand-in file
scenario 9 swaps in with `swap_ad_binary <its path>` and replaces with
`swap_ad_binary release`, each swap checking the shim. It makes
`clean_restart --server`'s answer check after a failed teardown fail while every
other call still reaches the release:

- its first step checks the image marker and, without it, prints one line to
  stderr and exits 70, running nothing;
- the verb is the first argument after agent-director's global flags
  (`--store-path`, `--home`, `--tmux-command`, with their values);
- for `list` it prints nothing on standard output, one line on standard
  error, and exits 1;
- for every other verb it execs the release binary at the path
  `SCENARIO_RELEASE_BIN` names, with the same argv, standard streams and exit
  status;
- the shim logs every call before it runs the stand-in, so a refused `list`
  is in the shim's log like any other call. Like the shim, it reads no
  environment variable and runs under `bash -p`.

Harness agent-director calls and store helpers:

- `ad <arg>...` and `ad_capture <arg>...` run the scenario HOME's standard
  path, so every harness call goes through the shim to the scenario's binary,
  from the scenario's own shell: run as a plain command, the shim logs the
  script's shell (`$$`) as the call's parent. `ad_capture` sets `AD_RC`,
  `AD_OUT`, `AD_ERR` and the final attempt's epoch-microsecond `AD_STARTED_US` /
  `AD_FINISHED_US`; it never fails on the native call's status. `ad_admin` and
  `ad_admin_capture` run agent-director-admin at the admin path,
  through its shim; a scenario makes its `kill-finished` and `delete` only
  through `ad_kill_include_finished` and `ad_delete_unusable_row`.
- `ad_capture_retry [--deadline-ms <absolute-monotonic-ms> --] <arg>...` and
  `with_ad_read_retry <function> [args...]` opt direct captures or one invocation
  of a tolerant helper into bounded read retries through the same shim. Outside
  an explicit retry scope, `ad_capture` makes one attempt. The error, deadline
  and per-attempt evidence behavior is in
  [Asynchronous AD recovery assertions](../docs/testing-guide.md#asynchronous-ad-recovery-assertions).
- `ad_store_edit <statement>` runs exactly one `sqlite3` statement on the
  scenario's `state.db` under `SCENARIO_AD_ROOT` and fails with sqlite3's error;
  `ad_store_id` opens the store read-only and prints its store id, failing,
  saying why, unless it is 16 lowercase hex characters. `ad_store_row
  <instance-id>` opens it read-only and prints that id's row as a
  one-element JSON array, failing when no row has it. `ad_store_peek
  <instance-id>` prints the row as one object in `get`'s shape (labels an
  object, `launch_started_at` ISO, NULL columns left out), or nothing when
  no row has it. From 0.18.0 a harness `get`, `status` or `list` checks the
  rows it reads and may mark or note them, so a passive observation reads
  the store with `ad_store_peek`; `ad_release_at_least <X.Y.Z>` says whether
  the installed release is that version or later.
  `ad_store_pending_no_launch <instance-id>` is one such edit (see The stub
  worker). The root and row schema follow the fixture's stage: the old
  0.10.0 seed store until `install_ad_release` migrates it, then the store
  maintained by the selected current runtime. The 0.17.0 displayed-state
  fixture creates its own store and never downgrades this one.
- `ad_store_backup <dest>` is the switch-over runbook's online backup of the
  store (step 8): sqlite3's `.backup`, the store opened read-only, into
  `<dest>`, a new file under `SCENARIO_ROOT` (as written and by the real path
  of its directory) whose path holds no `'` or control character. It then
  fails unless the copy's `PRAGMA integrity_check` reads `ok`.
- `check_ad_runtime <binary> <record> [<step>]` checks the runtime's version,
  commit and SHA-256 against its release record. It hashes the file before
  executing `version`, returns 1 only for an identity mismatch, and fails
  setup for missing files or malformed records/answers. Passing observations
  are printed and appended to `SCENARIO_ROOT/ad-runtime.jsonl` with the step,
  path, version, full commit and hash. `SCENARIO_INSTALLED_AD_RECORD` names
  the record selected by the last successful release install; the legacy
  fixture has its own record. See [image provenance](../docker/README.md#what-the-base-holds).
- `write_ad_settings [--pause <value>] [--state <key>=<seconds>] [<key>=<value>...]`
  is the one writer of the scenario HOME's agent-director settings file.
  The file is HOME joined with the package's
  `AD_SETTINGS_RELATIVE_PATH`, and the table and pause-key names are the
  package's too, all read through `fixtures/fmk-texts.ts`. It replaces the
  file whole by one rename (`write_file`), so neither agent-director nor
  CSCB reads half a file: a `[tmux]` table holding each `<key> = <value>`
  in the order given, then, with `--pause`, a `[pause]` table holding
  `timeout_seconds = <value>`. These values are written as the TOML text given,
  so a value below its minimum or of the wrong type can be written on
  purpose. Repeated `--state` arguments add a separate `[state]` table;
  only `idle_screen_timeout_seconds` and `needs_intelligence_timeout_seconds`
  are accepted, each once, with integer seconds from 1 to 9223372036.
  Tests 42/43 use 2 and 30 seconds respectively, keeping the legacy
  permission interval at its default. With no argument it removes the file, which puts agent-director
  back on its defaults. It fails on a key that is not a lowercase TOML bare
  key, a key given twice, or a value that is empty or holds a control
  character, and refuses a settings directory
  that resolves outside `SCENARIO_ROOT` (by `realpath -e`: checked, when the
  directory exists, before the file is removed or the directory created,
  and again once it is created) or a path that is not a regular
  file. It then reads the file back, fails unless it holds exactly what was
  written, and sets `AD_SETTINGS_FILE` to its path.
  `_scenario_ad_tmux_setting`, the stub's re-fire and
  `ad_store_mark_finished` read the `[tmux]` values it writes.
- Each of these, `install_ad_shim` and every other install helper above, and
  every helper under Harness-only steps below, calls `require_ci_image` and
  then `require_scenario_home` as its first two steps (see Image marker).

The tmux shim and CSCB processes (fmk mode). A CSCB process is the bot
server, or a CLI command or driver the scenario runs: every `start` run
(`run_start`, `start_server`), every `stop` run (`stop_server` and the
trap's), every bot server they leave, and every command run through
`cscb_run`. Each starts with the tmux shim's bin directory
(`SCENARIO_TMUX_SHIM_BIN`, `$SCENARIO_ROOT/tmux-shim/bin`) first on its PATH.
agent-director runs `tmux` from its caller's PATH, and the client passes its
caller's whole environment on, so every tmux call agent-director makes for
CSCB reaches the shim. The scenario's own shell keeps the real tmux and never
has the shim on its PATH.

- `cscb_run <command> [<arg>...]` runs a CLI command (of the package under
  test or another) or a driver as a CSCB process: recorded with role `run`,
  the shim first on its PATH, standard streams passed through, its status
  returned. `<command>` is a program, run directly or through `env`, never
  through `timeout`, `bash -c` or another process that would stay its parent.
  It registers `SLACK_STATE_DIR` (when it is under `SCENARIO_ROOT`), so the
  trap stops a server the command leaves there. In shared mode it runs the
  command with no shim and no record.
- `tmux_shim_mode <mode> [<delay-s>]` sets the shim's mode by an atomic write
  of its mode file (`SCENARIO_TMUX_SHIM_MODE_FILE`); the shim's next call
  reads it. Only `slow-create` and `wedge` take a delay, a whole or decimal
  number of seconds. It fails on an unknown mode, a delay for any other mode
  and in shared mode. The mode is `log` from setup on.
- `tmux_shim_mode fail-kill --targets <target>...` (a harness addition) sets `fail-kill` limited to the targets
  given, each a session name, a session id (`$N`) or a pane id (`%N`): the
  mode file holds the mode line, then one target per line, written
  atomically. It fails on `--targets` after any other mode, on no target and
  on an empty target or one holding a control character. A later
  `tmux_shim_mode` call replaces the list.

The tmux shim (`fixtures/tmux-shim.sh`, installed as
`$SCENARIO_ROOT/tmux-shim/bin/tmux`):

- finds its files from its own path, never from an environment variable:
  the real tmux (`tmux.real`, a link to the tmux `scenario.sh` resolved before
  it changed PATH), the mode file and its log (`tmux-shim.log`,
  `SCENARIO_TMUX_SHIM_LOG`), all in `$SCENARIO_ROOT/tmux-shim`
  (`SCENARIO_TMUX_SHIM_DIR`). It refuses, running nothing and exiting 70, when
  the real tmux is missing, is the shim's own file or carries the shim's
  marker;
- for every call, in every mode, first appends one `call` line to its log,
  holding the parent's PID, the parent's command line and argv, in the
  agent-director shim's six-field format. When it cannot append the line it
  runs nothing and exits 70, so no call goes unlogged;
- then reads its mode from the mode file: one line, `<mode>` or
  `<mode> <delay-s>`. No file reads as `log`; an unreadable file, an unknown
  mode or a delay that is not a number of seconds runs nothing and exits 70.
  For `fail-kill` only, the lines after the first are its target list (see
  fail-kill's target list below); a list beside any other mode runs nothing
  and exits 70. The file is opened once per call, so the mode and its list
  come from one version of it;
- reads each command of a chained call after tmux's global options, and
  matches a command name as tmux does (its full name, its alias or a prefix
  no other command shares). A call with no command, and neither `-c` nor
  `-V`, is tmux's default `new-session`.

| Mode | Acts on a call whose commands include | What it does to that call | Every other call |
|---|---|---|---|
| `log` | (none) | | runs the real tmux |
| `fail-kill` | `kill-session` or `kill-pane` (with a target list, one aimed at a listed target) | runs nothing, so kills nothing; one `tmux-shim:` line on standard error; exits 1 | runs the real tmux (with a target list, a kill aimed elsewhere included) |
| `fail-create` | `new-session` | runs nothing, so creates nothing; nothing on standard output and one `tmux-shim:` line (which tmux never gives) on standard error; exits 1. agent-director answers `ErrTmuxSessionCreate` and a plain spawn's row stays `pending` | runs the real tmux |
| `slow-create` | `new-session` | runs the whole chained call through the real tmux (agent-director's `@ad_owner` and `@ad_pane` labels with it), then waits the delay (default 15 s, longer than agent-director's default `create_timeout_ms` of 5000) and exits with tmux's status: the launch times out with its session present | runs the real tmux |
| `wedge` | any command | waits the delay (default 60 s, longer than every agent-director call timeout at its defaults), then prints one `tmux-shim:` line on standard error and exits 1, having run no tmux | (every call is waited) |

A wait runs `sleep` with its standard streams on `/dev/null`, so a `sleep`
left behind when agent-director's call timeout kills the shim holds none of
agent-director's pipes.

fail-kill's target list (a harness addition). With no list, `fail-kill` fails every kill, as the table says. With
one, only a call holding a `kill-session` or `kill-pane` aimed at a listed
target fails, and fails whole, running none of its commands; every other
call runs the real tmux. A kill's target is its `-t` value (`-t <t>`,
`-t<t>`, or `t` last in a flag cluster such as `-at <t>`), read up to `--`
or its first word that is not a flag; a kill with no `-t` is aimed at no
listed target. A target and a listed one are compared after a leading `=`
and everything from the first `:` on are dropped from each, so `=name`,
`name:`, `$N` and `%N` (agent-director's own forms, `kill-session -t $N` and
`kill-pane -t %N`) match the listed `name`, `$N` or `%N`. Blank lines in the
list are skipped. A scenario that limits one row's kill lists that row's
session name, session id and pane id.

The CSCB process record (`SCENARIO_CSCB_RECORD`,
`$SCENARIO_ROOT/cscb-processes`) never drops a process. Each entry holds the
process's role (`start`, `stop`, `server` or `run`), its PID, its start time
from `/proc` and the time it started, and a later `gone` time once the
harness sees it ended. A run records itself, in the subshell that then execs
the command, before the command starts. A bot server is recorded once the
harness sees its PID in a state dir's `server.pid` (after every CSCB run, in
`start_server`, before every read of the record and in the trap). A log
line's parent is a CSCB process only when its PPID is an entry's PID and its
time lies in that entry's window, so a PID the system gives to another
process later never matches. A bot server that exits before it writes its PID
file (a start the server refuses) is not recorded, so its agent-director
calls (its version probe) are not counted as CSCB's.

`SCENARIO_SHELL_CMDLINE` is the script's own command line, quoted as the
shims quote a parent's: the parent field of every call the scenario's shell,
or a subshell of it, makes.

Closing assertions (fmk mode). Each reads the tmux
shim's log, the agent-director shim's log and the record, takes only `call`
lines (never a stub's `stop` line) and fails on a line not in the shims'
format. It reads an agent-director call's verb as the first word after
agent-director's global flags (`--store-path`, `--home`, `--tmux-command`).
On failure it prints each offending line indented, then a FAIL line naming
itself, how many lines and their numbers.

| Assertion | Fails on | Positive control: fails unless |
|---|---|---|
| `assert_no_server_tmux` | any tmux shim line whose parent is a bot server the scenario started | some tmux line's parent is an agent-director process a CSCB process ran: its PID is that of the latest agent-director shim `call` line at or before it, that call's parent is a CSCB process, and the parent's argv[0] is `agent-director`. The harness's own spawns never meet it |
| `assert_no_cscb_include_finished` | any finished-row kill, agent-director-admin's `kill-finished` or an agent-director `kill` call carrying `--include-finished` (`-` or `--`, with or without `=<value>`), whose parent is not the scenario's own shell or a subshell of it (a command substitution or pipeline element included): a parent whose command line is `SCENARIO_SHELL_CMDLINE` and that no CSCB process held | some agent-director call's parent is a bot server the scenario started (its version probe) |
| `assert_no_cscb_delete` | any `delete` call (agent-director-admin's, or an earlier agent-director's) whose parent is not the scenario's own shell or a subshell of it, told apart as for `assert_no_cscb_include_finished`. Any other parent fails, a CSCB process the record does not hold included (a server refused before it wrote its PID file). The harness's own `ad_delete_unusable_row` passes. The failure text is "run delete from a parent other than the scenario's own shell or a subshell of it" | (no positive control) |

Ordinary serving fmk scripts end with all three, in their own shell, whatever the tmux
shim's mode. The positive controls keep an empty or bypassed log from passing:
both need the scenario's own CSCB lines, so these scripts start at least
one bot server, and have agent-director run tmux for at least one of their CSCB
processes.

Only the exact `test-43-fmk-displayed-legacy` and
`test-107-fmk-real-legacy-input` entrypoints use
`assert_legacy_teardown_no_finished` for the include-finished assertion. Both
have no CSCB serving startup and keep the same negative checks; each positive
control requires an AD shim
`call` parented by the recorded CSCB `run` process within that process's lifetime,
with argv exactly `[SCENARIO_CLI, stop, --stop-bots]`. Missing calls, foreign
parents, generic drivers, server substitutes and out-of-lifetime calls fail.

Tests 43 and 107 keep `assert_no_server_tmux` and `assert_no_cscb_delete`,
same-shell closure and cleanup rechecks, original exit status and credential-safe
diagnostics. Their teardown control needs no server record and supplies no
serving or native-input proof.

Only the exact names `test-41-fmk-real-codex`, `test-111-fmk-real-codex-ai-ac11`,
`test-112-fmk-real-codex-ai-ac12`, `test-115-fmk-real-codex-ai-ac15`,
`test-120-fmk-real-codex-ai-ac20` and `test-206-fmk-real-codex-ai-ac106`
select `assert_codex_d1_safety` instead. This D1 assertion requires zero server
starts and an empty CSCB process record, actual harness-parented agent-director
`spawn` and `send-keys`, and positive tmux calls parented by agent-director
with a preceding call from the harness. Any tmux outside that chain,
finished-row kill or delete fails, as do empty or malformed shim logs.

The trap enforces each script's selected closing assertions, after it has set the shim back to
`log` and stopped every server (its `stop` runs are CSCB processes, logged
like any other), for every fmk script, nested harness runs included; there
is no opt-out:

- a script that exits 0 without every selected assertion having passed in its own shell,
  over the scenario's own logs and record, fails, its FAIL line naming the
  assertions not passed. An assertion run in a subshell, or pointed at other
  files, does not count;
- when the selected assertions passed, the trap runs them again over the original whole logs, so a
  violating line written after them (while the trap stopped a server, for
  example) fails the run with a FAIL line starting
  `after the closing assertions:`.

Scenario 17 is `assert_no_server_tmux` across server-backed
fmk scripts: the bot server runs no tmux, and answers a startup dialog only
through agent-director. Its static half is
audit, `tests/fmk-source-audit.test.ts`. `/ci`
half is `assert_no_cscb_include_finished` across server-backed fmk scripts,
with `tests/fmk-source-audit.test.ts` as its unit half.

CSCB's agent-director calls. `cscb_ad_calls <verb> [<fragment>...]` prints
the agent-director shim's `call` lines whose parent is a CSCB process, whose
verb is `<verb>` (any verb when `<verb>` is empty) and whose arguments, joined
by single spaces, hold every fixed-string fragment in order;
`cscb_ad_count <verb> [<fragment>...]` prints how many. The harness's calls,
the stub's calls and any `stop` line never count.
`wait_for_cscb_ad_call <count-before> <timeout-s> <step> <verb>
[<fragment>...]` (a harness addition for scenarios 8 and 23, which scenario
24 uses too) waits until that count is above `<count-before>`, which the caller takes before the step it waits
on, then prints the next such line (`cscb_ad_calls`' line `<count-before>` +
1); it fails naming `<step>` when the count stays there for `<timeout-s>`.

Readers for the latch scenarios (fmk mode; harness additions
). Test 15 and the latch scenarios read the logs through these;
`scenario.sh`'s header gives each one's arguments and output.
Readers ignore an unterminated last shim-log line, which may still be being
written; complete malformed lines still fail.

- Marks. `ad_shim_mark` and `tmux_shim_mark` print a shim log's position
  now (how many lines it holds, 0 with no log). A reader taking
  `<from-mark>` and `<to-mark>` reads the lines after the first and up to
  the second; `-` is no bound.
- `ad_cscb_calls <instance-id|*> [<from-mark> [<to-mark>]]` prints one row
  per CSCB-parented agent-director call (the same filter as `cscb_ad_calls`)
  whose `--instance-id` is exactly `<instance-id>`, never one it is a
  prefix of; `*` takes every call that carries an instance id. A row is
  `<position> TAB <time> TAB <ppid> TAB <verb> TAB <instance id, or -> TAB
  <arguments>`: the line number in the shim's log, the line's time field,
  the CSCB process that ran the call, and the words after the verb.
- `wait_for_ad_cscb_call <instance-id> <verb> <min-count> <timeout-s>
  [<step>]` waits until that instance id has at least `<min-count>` such
  calls of `<verb>`, and fails naming the count found.
- `ad_cscb_verb_between <verb> <from-mark> <to-mark>` prints the same rows
  for a verb that carries no instance id (`find-missing`, `list`,
  `version`).
- `tmux_shim_targets <session-name|session-id|window-id|pane-id>
  [<from-mark> [<to-mark>]]` prints one row per tmux command, chained
  commands included, that reads from (`capture-pane`, `pipe-pane`), types
  into (`send-keys`, `send-prefix`, `paste-buffer`), kills or respawns a `-t`
  target naming the one given: the pane id exactly; a window id (`@N`)
  exactly, as the `-t` value's window part (`@N`, `@N.0`, `<session>:@N`),
  so `@1` never matches `@12`; for a session, its id, `=<name>` or
  `<name>`, or a session part written without `=` that is a prefix of the
  name (which tmux resolves to that session when no session has the exact
  name). Each command's options are read as tmux reads them, so an option
  that takes an argument (`send-keys`' `-c <client>`) never hides the `-t`
  after it.
- `slack_posts <channel> [<record>]` prints the text of each
  `chat.postMessage` to `<channel>` in the Slack stub's record (default
  `SCENARIO_SLACK_RECORD`), whole and followed by a NUL byte, in record
  order (see Slack stub).
- `ad_trail_events <event> [<instance-id>]` runs `require_ci_image` and
  `require_scenario_home` first, then prints the scenario HOME's
  agent-director trail records (`ad-trail.jsonl` under `SCENARIO_AD_ROOT`) of that
  event, and of that instance id when given, one JSON object per line. It
  only reads, using the root for the fixture's install stage as described above.
- `ad_missing_tick <instance-id> [<after-ms>]` prints the first
  `ad.find_missing.tick` record that marked the row missing at or after
  `<after-ms>`, and returns 1 when there is none. The tick names no caller.
- `ad_mark_caller <tick> [<from-mark> [<by> [<through-mark>]]]` prints
  every call that could have made the tick: each shim `call` line after the
  mark, started before
  the tick's millisecond ends (and at or before `<by>`, a time with six
  decimals, when given), whose verb could make a tick of its `source`
  (`ad_find_missing`: `find-missing` or `sweep`; `ad_recovery`: `list`, or
  `status`, `get` or `pause` naming the row), one per line in log order as
  `<position> TAB <time> TAB <ppid> TAB <verb> TAB <cscb|other>`, and
  returns 1 when no line could have made it. agent-director commits the mark
  before it stamps the tick, so a call that started after the marking call
  can still be listed: a caller asserts its claim over every line, never one
  picked line. Pass as `<by>` the time a read that returned the row missing
  had ended; a call started after it cannot have made the mark.

  Given `<through-mark>`, include only lines up to that physical cut.
  Take it after a passive missing observation and before the verifier's get,
  so delayed tick emission cannot make that later get a marking candidate.

  A list must admit the tick's prior state and match every label filter against
  the passive store row. Only a valid paired sidecar end strictly before the
  tick's millisecond excludes a call; missing or unusable ends retain it.
  This assumes a continuous shared wall clock (see the
  [helper contract](../docs/testing-guide.md#asynchronous-ad-recovery-assertions)).

  Historical labels are unavailable, and candidates may overlap, so candidates
  from different parents fail as ambiguous when any is not CSCB's. List limits
  and display filters remain an approximation.
- `ad_confirmed_mark_callers <get-row> <prior-state> <from-mark> <through-mark>`
  attributes a confirmed missing mark at `confirmations.state.confirmed_at`,
  with the same physical bounds, selector checks, conservative paired ends
  and owner-ambiguity rule. A confirmation does not identify its invoking verb
  family, so eligible calls include both read/pause recovery and explicit
  find-missing/sweep calls.

  Its seven columns are `<position> TAB <time> TAB <ppid> TAB <verb> TAB
  <cscb|other> TAB <CLI pid> TAB <end upper bound in microseconds, or ->`.
  The tick helper retains its five-column output; see the
  [scenario header contract](integration/lib/scenario.sh) for both helpers.
- `ad_mark_time_ms <utc-millisecond-stamp>` parses a required UTC timestamp
  with three fractional digits into epoch milliseconds. Missing or malformed
  stamps fail rather than being interpreted relative to now.
- `ad_pending_mark_ticks <instance-id> <from-ms>` returns raw state-bearing
  recovery ticks for the episode, validating timestamps before the lower-bound
  comparison. The case checks their count, state, source, reason and identity;
  filtering only for a desired new state would hide contradictory evidence.
- `ad_mark_producers_finished <seven-column-callers>` requires each eligible
  CLI's exact paired end or `ad_mark_producer_gone <cli-pid>` proof of ESRCH or
  zombie. Live, reused or inaccessible PIDs remain unknown; a missing optional
  end alone proves nothing. These guarded checks classify unavailable recovery
  records; they do not establish agent state or successful AD execution.

Call windows (fmk mode; scenario 10; each a harness addition). The marks are `ad_shim_mark`'s (above).
`cscb_ad_calls_between <from-mark> <to-mark|-> <verb> [<fragment>...]` and
`cscb_ad_count_between` with the same arguments are `cscb_ad_calls` and
`cscb_ad_count` over only the log's lines after `<from-mark>` up to
`<to-mark>` (`-`: the log's end now), read from a copy of those lines under
`SCENARIO_ROOT` with the same CSCB process record, so a script counts one
re-check round's calls. Each runs `require_ci_image` and then
`require_scenario_home` first, before it copies a line.

Slack posts (scenario 10; each a harness addition). `slack_record_mark <record>` prints the last `seq` of a Slack stub
record under `SCENARIO_ROOT` (0 when it holds none).
`slack_label_posts <record> <label> [<after-seq>]` prints the text of each
`chat.postMessage` the stub recorded for the token label `<label>` with a
`seq` above `<after-seq>` (default 0), in record order, one JSON string per
line (`jq -r` gives a post's text back). Each runs `require_ci_image` first
and refuses a record that is not a file under `SCENARIO_ROOT`.

Slack pushes and the stub session's records (both modes; harness additions,
). These three helpers drive an event into CSCB through the
Slack stub and read what reached the stub worker's MCP session. `scenario.sh`'s
header gives each one's arguments and output; the formats are under Slack
stub (the push control) and The stub worker (the session's records and tool
calls). Two settings feed them:

- `SCENARIO_STUB_DIR`, the directory holding the scenario's stub worker and
  its copy of `fixtures/stub-mcp-session.ts`, where the client keeps its
  records. Fmk setup sets it to `SCENARIO_BIN`; a shared-mode script sets it
  to the directory it copied the stub and the client into. It must be a
  directory under `SCENARIO_ROOT`, as written and by real path, holding the
  client as a regular file, not a symlink.
- `SCENARIO_SLACK_STUB_URL`, the Slack stub's base URL, exactly
  `http://127.0.0.1:<port>` (no path, no trailing `/`, never port 3100). The
  script sets it once the stub's ready file exists.

A setting that is unset or bad fails the step at once, with its reason.

- `slack_stub_push [--expect-refused] <label> <event-json> [<flag>]` pushes
  one `events_api` envelope carrying `<event-json>` (the inner event, a JSON
  object) over the WebSocket the token label `<label>` opened last, bounded
  at 10 s (`SCENARIO_SLACK_PUSH_S`). `<flag>` sets the payload's
  `is_ext_shared_channel`: not given or empty, `false`; `omit`, left out;
  any other JSON value (`true`, `false`, `"yes"`, `null`, `1`), sent as
  given; anything else fails. It prints the envelope ID of a sent push, and
  fails the scenario, naming `<label>` and the stub's reason, when the stub
  refuses the push or does not answer in time. With `--expect-refused` (a
  positive control, such as a push to a label with no open WebSocket) it
  succeeds only on a refusal, printing the stub's reason (`no-open-socket`
  for that label), and fails when the push is sent or the stub does not
  answer or gives no reason.
- `stub_session_deliveries <dir>` prints the delivery record of the working
  directory `<dir>` (a directory under `SCENARIO_ROOT`, as written and by real
  path): one JSON object per line, as recorded, in record order, complete
  lines only. It prints nothing before the first delivery, and only reads.
- `stub_session_call <dir> <tool> <json-args>` calls the MCP tool `<tool>` (1
  to 128 letters, digits, `_`, `-` or `.`) with `<json-args>` (a JSON object)
  over the session of the stub working in `<dir>`, with `method: "tools/call"`,
  `tool` and `arguments` fields. It appends one request
  line with an ID unique in the scenario to the directory's request file, in
  one write (at most 4000 bytes, `SCENARIO_STUB_REQUEST_MAX_BYTES`), then
  polls the results record for that ID for at most 30 s
  (`SCENARIO_STUB_CALL_S`) and prints the result line as recorded. It fails,
  naming `<tool>`, the request ID and `<dir>`, when no result line arrives in
  time; an `isError: true` result is the scenario's to judge, not a failure.
  A longer line is refused. For arguments too long for one line, add
  `arguments-file`: the arguments go whole into a new
  `stub-mcp-arguments.<key>.<id>.json` beside the request file (at most
  64 KiB, `SCENARIO_STUB_ARGUMENTS_MAX_BYTES`), and the request line carries
  `arguments_file` naming it instead of `arguments`. The client reads only
  that request's own regular file there, and neither side prints its content.

- `stub_session_list_tools <dir>` negotiates `tools/list` through the same
  `_scenario_stub_request` exchange; its request holds only `id` and `method`,
  and its result text is the SDK tools list as JSON. A method is never passed
  as a tool name. Result shape, request/result paths, polling, skip order and
  timeout bounds are shared and unchanged.

Each refuses outside the `cscb-ci` image (`require_ci_image` is its first
step; see Image marker) and works in both modes. Each reads and writes only
under `SCENARIO_ROOT`: both session request helpers write only the request
file in `SCENARIO_STUB_DIR` through `_scenario_stub_request`; the delivery
reader writes nothing. The shared exchange accepts only `tools/call` and
`tools/list` and guards before checks or writes.

CSCB's tmux calls (fmk mode; scenario 26; each a harness addition). `cscb_tmux_calls [<fragment>...]` prints the tmux
shim's `call` lines whose parent is any CSCB process the record holds at the
line's time (a bot server, a `start` or `stop` run, or a CLI command or
driver run through `cscb_run`), and whose words, joined by single spaces,
hold every fixed-string fragment in order; `cscb_tmux_count` with the same
arguments prints how many. A line whose parent is agent-director, the
scenario's own shell or a stub is never one. `assert_no_server_tmux` reads
bot-server parents only.

Matchers. A matcher is one or more fixed-string
fragments that must appear on one line in the given order, with anything
between them; there is no regex. A plain string is a one-fragment matcher, so
`count_log`, `expect_count`, `wait_for_log`, `wait_for_count`, `count_in`,
`first_log_line`, `last_log_line` and `pending_has_line` take either. Build a
multi-fragment matcher with `matcher <fragment>...`. A scenario asserts a
line's class prefix, persona ref and one distinguishing fragment, never a
whole sentence: the full wording is owned by the unit tests, and a script that
quotes it breaks on every rewording.

The line builders return such matchers, each fragment taken from `src/` (the
helper's header names the function behind each):

| Builder | Matches |
|---|---|
| `persona_ref <name>` | the text `"<name>" (key=<key>)` (not a matcher) |
| `persona_start_match <index> <name>` | the `persona-start` line for that entry |
| `session_connected_match <name>` | the `Session connected` line for that persona's new MCP session |
| `session_barrier_mark [--position] <name>...` | not a matcher: before a server (re)start, records each persona's `Session connected` count; with `--position` (inside one server, where a session can connect and drop again), `server.log`'s line count instead |
| `session_barrier_wait <timeout-s> <step>` | not a matcher: under one timeout, waits until every marked persona's count has risen or, with `--position`, its last `Session connected` line follows the mark and its last `MCP session dropped` line, so no MCP request goes to a stale session; fails naming the personas still waiting |
| `skip_match <name> [<cwd>]` | the dry-run spawn skip, optionally with its `cwd=` |
| `completion_match <n>` | the start pass's completion line for `<n>` personas |
| `counts [<field>=<n>]...` | the reload counts text (not a matcher); unnamed fields are 0 |
| `preview_header_match [<field>=<n>]...` | the `reload-preview` header with those counts |
| `applied_match [<field>=<n>]...` | the `reload-applied` line with those counts and the record path |
| `destructive_match <name> <setting>` | the `DESTRUCTIVE:` line for that persona and setting |

`expect_completion <n> <step> <part>...` checks the last completion line holds
each `<n> <what>` part. `check_pending_layout` checks the pending file's
header (`PENDING_HEADER`), fingerprint line and counts.
`hold_not_applied <hold-s> <step> [<command>...]` proves a change is held:
for `<hold-s>` seconds the last-applied record keeps its inode and bytes, no
new `reload-applied` line appears and `<command>` stays true, and the pending
file still exists afterwards.

Processes. `stop_server` forgets its daemon's PID once the daemon is gone
(in fmk mode the CSCB process record keeps it, with its window), and
`stop_tracked_pid <pid> [<timeout-s>] [<step>]` stops a tracked process,
fails unless it is gone in time, and forgets it. Before the trap signals any
PID it checks the process is still the scenario's (a child of the script's
shell, or a process whose environment holds this `SCENARIO_ROOT`), so a PID
the system reused is left alone; `start_server` fails if its daemon does not
carry `SCENARIO_ROOT`. `on_exit <function>` registers extra cleanup: the trap
runs the hooks in registration order, each in a subshell, after every process
is stopped and before the scratch root is removed, on success and failure
alike. A failing hook turns a pass into a FAIL.

The contract for a scenario:

- Start and stop only through `start_server` / `stop_server` (or `run_start`
  for a start expected to fail). `start` runs with the token environment
  variables and `CSCB_PERSONA` unset, and with `SLACK_DRY_RUN=1` unless
  `--live` is passed. For a child-environment boundary test only, the optional
  `SCENARIO_START_ENV` bash array appends fake-only `NAME=value` assignments
  after the ordinary unsets. Test 21 sets it for the first launch and unsets
  it immediately afterwards; other scenarios leave it unset.
- Wait with `wait_for_log`, `wait_for_count`, `wait_for_file` or
  `wait_until`, each with a stated bound, never a fixed `sleep`. The reload
  tick runs 5 s after the previous pass and cannot be shortened.
- Write config and credentials with `write_config` / `write_file`, which
  write atomically so a reload tick never reads a half-written file.
- Build fake tokens only with `fake_token`, and check for leaks with
  `count_token_like`, which prints a count and never the matched text. No
  token literal may appear under `tests/` (`tests/secrecy-audit.test.ts`).
- Assert with matchers built from fragments (see above), never a whole
  sentence copied from `src/`.
- Never replace the EXIT trap. Register a background process with
  `track_pid` and extra cleanup with `on_exit` instead.
- In fmk mode, keep HOME, `TMUX_TMPDIR` and PATH as sourcing set them; make
  every harness agent-director call with `ad` or `ad_capture` (or, for
  agent-director-admin, its two helpers below), every store
  read or edit with `ad_store_id` or `ad_store_edit`, every copy of the store
  with `ad_store_backup`, and every change to the
  install with the helpers above, followed by `reshim_ad` after any
  `install.sh` run; run every other CSCB CLI command or driver through
  `cscb_run`; and follow Rules for every fmk scenario below.

### Rules for every fmk scenario

These hold for every fmk script:

- It runs on the image's recorded runtime/client, with committed base pins
  0.22.0, or a candidate overlay when one is given,
  unless it selects the
  0.10.0 migration fixture or the isolated 0.17.0 displayed-state fixture
  through `SCENARIO_AD_START`. It runs at
  agent-director's default settings, with no `config.toml`, unless it is
  scenario 10, 20 (Test 23) or 24 (Test 26), which write a `[tmux]` table with
  `write_ad_settings`. Test 0, the harness's
  self-check rather than a scenario, writes one once its re-fire legs are
  done, for its finished-row kill (see Layout), and Tests 42/43 set only the
  `[state]` timeouts described above through the same guarded writer.
- It runs with both shims: `tmux-shim.sh` first on the PATH of its CSCB
  processes, in `log` mode unless the scenario sets `fail-kill` (whole, or
  limited to a target list), `fail-create`, `slow-create` or `wedge` with
  `tmux_shim_mode`; and
  `agent-director-shim.sh` in front of the agent-director binary.
- It ends with `assert_no_server_tmux`, `assert_no_cscb_include_finished` and
  `assert_no_cscb_delete`, or `assert_codex_d1_safety` for the exact six
  Codex D1 entrypoints, whatever the shim's mode. Only the exact
  `test-43-fmk-displayed-legacy` and `test-107-fmk-real-legacy-input` entrypoints
  replace the include-finished assertion with `assert_legacy_teardown_no_finished`.
  The trap fails a script
  that skips its required assertions (see Closing assertions).
- Where a scenario has a human act, the harness plays the human from the
  scenario's own shell, never from a CSCB process: `ad` or `ad_capture` as a
  plain command, in `$( … )` or in a pipeline, never through `timeout` or
  another wrapper process (its parent would not be the shell). The harness,
  never CSCB, seeds an `@ad_owner` label, renames a session or sets
  `remain-on-exit`, and every seeded label or pane follows the contract seeding
  rules: each `@ad_owner` label ends with the scenario store's own store id
  (`ad_store_id`) unless the step seeds another store's session, and every
  seeded leftover carries `@ad_pane` on its worker's pane.
- A check that counts or rules out CSCB's agent-director calls reads only the
  shim log lines whose parent is a CSCB process (`cscb_ad_calls`,
  `cscb_ad_count`). The stub worker's own calls, any `stop` line (the kind
  the line format reserves for `stub-claude.sh`) and the harness's calls are
  not CSCB's.
- A latched persona's row is marked `missing` by a `find-missing` loop the
  harness runs (`run_find_missing_loop`, see Harness-only steps), because
  CSCB makes no extra calls for a latched persona. For an unlatched persona,
  CSCB's own pending-row runs mark it, and the harness runs no `find-missing`
  for it. The exceptions are scenario 26's decision D2 and test-28's leg 8
  (forced reuse spawn) (see The find-missing loop).
- A check that no row was deleted reads the row afterwards: it is present, in
  any state.
- CSCB's timings are shortened only through its configuration
  (`health_check_interval`, `session_restart_delay`) and the package's
  exported seams, never by editing `src/`; the writers listed below use the
  test-only `test_timer_overrides` block of that configuration (next bullet).
  agent-director's are changed only through the `[tmux]` table of scenarios
  10, 20 and 24, written with
  `write_ad_settings`, beside which scenario 24 also writes a `[pause]`
  table; every other scenario
  waits out agent-director's default windows (at least 300 s where it needs
  the starting-session bound, as the finished-row kill does).
- The complete test-only timer-override writers are `test-23-fmk-latch-recheck.sh`,
  `test-26-fmk-timing-settings.sh`, `test-32-fmk-real-order.sh`,
  `test-42-fmk-displayed-current.sh`, `test-44-fmk-thread-burst.sh`, all 16 membership entrypoints in
  [Layout](#layout) (45/48/51–64), and the separate heavy
  `test-101-fmk-real-busy.sh` and `test-108-fmk-real-idle-wake.sh`. Test 32 writes through `lib/real-scenario.sh`
  and `fixtures/sr8-evidence.ts`; Test 44 and membership's common helper use
  that same config writer for `queue_compact_interval_ms` (Test 32 keeps its
  production value). Test 42 and heavy Tests 101/108 use `delivery_stuck_after_ms`.
  Recovery 46/65/66/67 writes no override. The block is the
  top-level `test_timer_overrides` object of the `config.json` the scenario
  writes; it is off by default, never written into a user's configuration
  or shipped settings example, and undocumented for users. Keep any timer
  whose actual duration the case asserts at its production value (see
  [Test-only timer overrides](../docs/testing-guide.md#integration-scripts-run-only-in-docker-ci)).
  The retry timer's base and ceiling
  (`unavailable_retry_base_s`, `unavailable_retry_ceiling_s`) are set
  together, the ceiling not below the base.
- The server reads the block once at each start, from the start-time
  configuration, so a leg that changes the set removes
  `config.json.last-applied` and restarts. Every start with a non-empty block
  logs exactly one `TEST TIMER OVERRIDES ACTIVE` line, which the script
  requires (`expect_one_overrides_line`, with the line's stem from
  `overrides_stem`) and compares whole with the printer's
  `buildTestTimerOverridesLine` for the same set.
- The scenario prints every value it uses from `fixtures/fmk-texts.ts`
  (`testTimerOverridesBlock`, `effectiveTestTimer`, `adLaunchBoundMs`,
  `unavailableRetryDueS`), never retyped. A timer whose production value an
  assertion depends on is left at it.
- Posts are read from the Slack stub's record (`slack-stub-server.ts
  --record`), with `slack_posts` (by channel) or `slack_label_posts` (by
  token label).
- Shim logs are read by parent process, as above, never by scraping a pane.
- A value CSCB defines (a needle, a log prefix, a pace, a default setting) is
  printed from the installed package by `fixtures/fmk-texts.ts`, never
  retyped. A scenario that needs another value adds a named entry there;
  there is no second printer.

### fmk scenario list

Each HO §7 scenario's script, what it drives and what it checks. The
script's header comment is its full specification.

Test 14 independently enumerates live stub workers and requires each leg's
minimum count. For each worker, a harness `list --tmux-session-name <session> --limit 1`
discovers an ID; single-ID `get` must match both that ID and the worker's exact
`tmux_session_name`. Failed, vanished or unusable evidence fails accounting.
These harness observations are excluded from CSCB call counts.

| Scenario | Script | Sites | Outcomes checked | Modes, helpers and settings |
|---|---|---|---|---|
| 16 | `test-14-fmk-kill-fails.sh` (leg 0, its first) | Seed legacy rows A, B, P and Q on 0.10.0; end all workers with the old CLI and reconcile every row to `ended` or `missing` before `install_ad_release`. Verify migration preserves identity, session name, labels and exact terminal state, then rebuild released live fixtures with `--reuse-finished` using the migrated ids and session names. P's `pending` state without a launch start is injected only after upgrade | The first start sweep keeps all rows and performs bounded kills; A's current released launch owns its session, so targeted `fail-kill` drives every retry and the orphan-cleanup alert. P latches without a CSCB kill; Q is retired as absent at start. Cleanup ends fixture sessions and reconciles rows before later legs. From AD 0.18.0 the sweep list marks P missing: require a passive missing observation and confirmed tmux store evidence in the start window, with CSCB-only attribution. A retained tick corroborates; its absence requires the same seeded episode, completed producers and a final empty snapshot. P is kept without a kill or launch-start latch, then its reuse spawn latches as `leftover` with one CONFLICT notice; the summary is `4 k (4-k) (3-k) 1 0`. | Released live fixtures after quiescent migration; targeted tmux `fail-kill` for A; `at-once` workers for A, B and Q, `silent` for P; no worker crosses the installer |
| 2 | `test-14-fmk-kill-fails.sh` | The start sweep (a persona removed while its worker runs); a `config_dir` mismatch, met at the collision ladder's `pending` branch by a start; a `cwd` mismatch, met by a running server's first pending-only retry. `resume_enabled=false` is not driven here: leaves it, with `ErrSpawnNotResumable` with dead evidence, to unit test (dead evidence means the session is gone, so agent-director's kill sends no kill for the shim to fail) | Every kill try answers `ErrTmuxKillFailed`, `KILL_RETRY_TRIES` tries; no CSCB delete or launch (spawn or resume) of the leg's id follows; the row is kept (read afterwards, present). One alert is routed at the start sweep, one `orphan-cleanup` startup-errors entry and one server-log line, nothing to Slack; at a `config_dir` or `cwd` mismatch, one ordinary alert at the persona's destination, quoting agent-director's description, and no second alert through one further retry (no post of any text at the destination for a hold of at least 5 s and at least twice the first alert's latency plus 5 s, and the same count just before the leg's stop). No `tmux-unresponsive` post and no `tmux-unresponsive` started line (for the start sweep, for any persona) | tmux-shim `fail-kill` for the kills checked (`log` while a leg launches); stub modes `startup-trust` (reporting, the start sweep's persona) and `silent` (the mismatch personas, whose rows stay `pending`); the mismatch made by re-pointing a symlinked directory (`repoint_symlink`); agent-director's default settings, no `config.toml`, so `kill_exit_wait_ms` is its default, 5000 ms, measured (slowest exit 603 ms), and the retry makes 3 tries 2 s apart; `health_check_interval` 0; starts on 0.10.0 (`SCENARIO_AD_START=0.10.0`), with scenario 16's seeding quiesced before `install_ad_release` and its live fixtures rebuilt afterwards, so legs 1 to 3 run on the release; values from `fixtures/fmk-texts.ts`; posts from the Slack stub's record |
| 15 | `test-14-fmk-kill-fails.sh` (leg 4, after scenario 2's legs) | A persona removal's teardown: persona R (a Slack destination, its worker reporting in) is up and its row `waiting`; the operator removes R from `config.json` and confirms the apply by renaming the pending file to the apply file (README "Reload") | R's teardown kill: each of its `KILL_RETRY_TRIES` tries answers `ErrTmuxKillFailed`, its tries ending exhausted; exactly one `persona-teardown-notice` startup-errors entry naming R, carrying the alert's ordinary version with the log-only closing sentence, and one server-log line of it; no CSCB delete; R's row present; R's key in the retired-key record with cause `removed`; nothing about R in the Slack stub's record after the edit, no `tmux-unresponsive` post and no `tmux-unresponsive` started line for R's key | tmux-shim `fail-kill` limited to R's session name, session id and pane id (`tmux_shim_mode fail-kill --targets`), `log` at the leg's end; stub mode `startup-trust`; agent-director's default settings; `health_check_interval` 0; values from `fixtures/fmk-texts.ts`; posts from the Slack stub's record |
| 6 | `test-18-fmk-wedged.sh` | Original Typed wedge fixtures. Personas A and B (kept) and X1, X2 and X3, each with its own key, credentials, channel (its Slack destination) and directories, launched in `log` until each row reads `waiting`. The harness plays the operator: a plain `stop` (every worker keeps running and every row stays live), X1 to X3 removed from `config.json`, the last-applied record moved aside (so the next start applies `config.json` as it stands), `wedge`, then a live start. Section 1 is that start's sweep (`reconcileOrphans`): the release's `list` is a store read with no tmux call, so it lists all five rows and reaches the kills of X1 to X3's live rows. Section 2 is A's and B's condition: their rows are kept, the start pass's plain spawns collide and route to `get`, and the start pass and each retry run the reconnect (fresh AD row/local guards, then separate reconnect text and Enter), whose tmux verbs are refused; the first refusal starts the persona's `tmux-unresponsive` condition and arms its retry timer, whose retries fall at 30, 90, 210, 450 and 750 s after it. The onset falls due at the first retry at least `TMUX_UNRESPONSIVE_ONSET_FLOOR_MS` after the first refusal and the alert once the threshold has passed; `wedge` is kept until both alerts have posted, so the retry at 450 s is the first after the unwedge. A separate startup leg starts refused R beside supported S in fresh state with faults reset. A subsequent cycle reuses that state after the leg's normal stop, restores R once, then previews/confirms refusal and restoration beside S; no restart follows the final restoration. | Section 1: the sweep's summary line reads 5 listed, none killed, 5 kept with 3 kills failed, 3 keys recorded as retired and none left for a latch; the first swept row gets exactly `KILL_RETRY_TRIES` (3) CSCB `kill` calls, its per-try lines (`killRetryTryLine`) ending `KILL_RETRY_NEXT_AGAIN` and then, on the last, `KILL_RETRY_NEXT_EXHAUSTED`, and each later row exactly 1, its one per-try line ending `KILL_RETRY_NEXT_BUDGET_SPENT` (the pass's retries are spent); the sweep's duration, from its CSCB `list` carrying the `service` label (read from the agent-director shim's log, as the sweep logs no start line) to its summary line, is at most (3 + the later rows) × CSCB's agent-director call timeout + 2 × `KILL_RETRY_SPACING_MS`, 304 s at the defaults (the measured duration is logged); CSCB makes no `delete`, and every X row is present (harness `get`). Section 2, for each of A and B: exactly one `tmux-unresponsive` started line; at most one onset post and none after its alert; exactly one alert, posted more than the alert threshold (360 s at agent-director's defaults) after the first refusal, and exactly one recovery, posted after the unwedge, each at the persona's destination as the persona notifier's prefix and then the printer's body; no restart-cap notice, cap-reached line, retry entry's cap-skip line or retry timer stopped at the cap; CSCB calls naming its id continue after its alert; no CSCB `kill`, `delete`, `resume` or reuse spawn naming its id, and the start pass's one plain spawn is the only `spawn` naming it (no relaunch); its row is present. Logged as `NOTE:` lines, not asserted: each persona's CSCB calls by verb, whether its onset posted, every post at its destination (readiness and notices use AD state and refusals only) and the status reads between the first swept row's tries. Ends with the three closing assertions. The supported peer authenticates, connects, gains MCP admission and completes one uniquely identified Slack delivery with one ACK and exact receipts; the refused persona gets no Slack/socket service, MCP admission or persona-specific CSCB AD call from start through normal stop, with exactly one safe startup-error/log and no Slack refusal post. The cycle checkpoints both AD/session/Conversation and MCP identities, leaves unconfirmed edits inactive, then observes target Slack close and old MCP HTTP 404 while its agent keeps running and S delivers a new uniquely acknowledged item. CSCB target calls are zero from just before refusal confirmation through both releases and throughout the following refused interval; harness observations are excluded by provenance, with no get/status exception. Two refused-time /interject items remain accepted-only until restoration, then drain in order with exact receipts/transcript and no extra input or trigger. Covered restoration makes one rejected plain-spawn probe, one conditional pause and one explicit busy_send resume, with exactly one replacement worker and the same native Conversation; the original Typed retained-worker/zero-resume assertions stay separate. Scenario evidence lives in `refusal-cycle/`; the expected summary is `cycle refused: shim=<before>:<refused>:<restore>; transition-calls=0 confirmed-calls=0 old-MCP=404 peer-receipts=2 queued=2`, followed by the restored FIFO/identity/call summary and measured elapsed time. These are scenario assertions, not a reported live pass or an exactly-once transport guarantee. A separate covered wedge/recovery persona is independent of the earlier covered refuse/restore cycle: its exact two-attempt sequence is spawn, conditional pause, failed resume before unwedge, then spawn and resume after unwedge, with two collision diagnostics and existing retry-1 evidence. It preserves native session/path with exactly one replacement, no reuse/extra pause/raw-key/destructive fallback, and leak-checked evidence under `/test-results/test-18-covered-wedge/`. | tmux-shim `log` while the personas launch, `wedge` (its default 60 s delay, longer than every tmux call timeout at agent-director's defaults) from just before the wedged start until both alerts have posted, then `log`; stub mode `startup-trust`; agent-director's default settings, no `config.toml` (alert threshold `adAlertThresholdMs` of the defaults); CSCB's agent-director call timeout at its default (`DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS`); `health_check_interval` 0 in `config.json`, so no health tick runs; the release start (`SCENARIO_AD_START` unset); live starts against the Slack stub; values from `fixtures/fmk-texts.ts`; posts from the Slack stub's record |
| 7 | `test-19-fmk-reuse.sh` | First a harness check of the two harness additions on a stub the harness starts itself (`seed_unlabelled`, no agent-director and no CSCB process): in `transcript-on-first-message` no transcript exists at its dialog, nor after Enter reports it in, nor for 2 s after a typed `/exit`; one exists once a line is typed, the typed exit sentinel ends it, and `stub_type_line` aimed at a missing pane fails. Then two legs, each with its own persona: E with `resume_enabled=false`, and F with a missing transcript (`resume_enabled` true). Each persona's first life comes up (`waiting`); the harness types the exit sentinel, so the row reads `ended`; in leg F the harness unlinks the transcript file, the path under `SCENARIO_ROOT` that the row's `jsonl_path` names. The persona's directory is switched to `transcript-on-first-message`, then a plain `stop` and a start: CSCB's spawn collides with the finished row and, in E, reuses it with no `resume`; in F, CSCB's `resume` meets `ErrJsonlMissing`, the lost-transcript diagnosis runs, then the reuse spawn | A background harness `get`, started before the start, observes `waiting` with a session after the leg mark. The AD trail must also contain the same instance's pending-to-waiting SessionStart transition and an applied SessionStart hook for that observed session after the mark; publication is awaited separately. Catching the transient pending window is not required and no fixed report-in delay is inserted. Exactly one CSCB-parented `spawn` of the persona's id carrying `--reuse-finished` (the agent-director shim's argv) after the leg's mark. E: no CSCB `resume`. F: a CSCB `resume`, and exactly one lost-transcript diagnosis line for the id, logged no later than the reuse spawn's call. A harness `get`'s `prior_sessions` does not hold the first life's session id. Exactly one server-log `pre_trust` line for the reuse spawn, with value `ok`. CSCB makes no `delete`, and the row is present. Then, with the server stopped by a plain `stop` and the new life ended by the exit sentinel before any message, the harness's own `resume` of the id (`ad_capture`) exits non-zero answering `ErrJsonlNeverWritten`, and the row is present. Logged as `NOTE:` lines, not asserted: each leg's CSCB calls of its id by verb, the new life's session id and `transcript_status`, the diagnosis's verdict (its startup-errors entries) and how many reads saw `pending`. Scenario 12's legs follow (next row), then scenario 18's, then the three closing assertions. From AD 0.18.0 the background observer reads the store, so it cannot mark the row itself. | Stub modes `startup-trust` (each first life) and `transcript-on-first-message` (each new life; a harness addition); `stub_type_line` with `STUB_EXIT_SENTINEL` (harness additions); each persona's `claude_config_dir` holding a `.claude.json` of `{}`, so agent-director's pre-trust answers `ok`; agent-director's default settings, no `config.toml`; `health_check_interval` 0 and `session_restart_delay` 0 in `config.json`; between legs `config.json` rewritten and the last-applied record moved aside while the server is stopped; the release start (`SCENARIO_AD_START` unset); live starts against the Slack stub; values from `fixtures/fmk-texts.ts` |
| 12 | `test-19-fmk-reuse.sh` (legs G and H, after scenario 7's legs) | Two legs, each with its own persona and a background harness `get` of its row until it reads `waiting` again. G, a `missing` row with no session id beside a leftover holding its name: G launches with the `silent` stub, so its row reads `pending` with a launch start and no `session_id`; before G (agent-director's pending grace) has passed from the launch start, the harness types the exit sentinel into G's pane (no hook fires, and the session closes with the stub), seeds a leftover (`seed_leftover`) named G's session name, labelled as an earlier launch of G's id with the store's own id (`ad_store_id`, `ad_owner_label`) and its pane carrying `ad_pane_label`'s label, running the `silent` stub, and switches G's directory to `startup-trust`. CSCB's own pending-row runs mark the row `missing` past G; its `resume` answers `ErrNoSessionId`, and the reuse spawn follows, refused while the leftover runs; after at least two refusals the harness ends the leftover by its session id (`end_session`). H, an `ended` row with a stale `config_dir` label beside its remaining session: H comes up (`waiting`); the harness sets `remain-on-exit` on its session and types the exit sentinel, so the row reads `ended` and the session stays with its pane dead; `repoint_symlink` re-points H's `claude_config_dir` symlink, then a plain `stop` and a start: CSCB's collision `get` reads the row `ended` with a `config_dir` label that is not the persona's, so it makes a reuse spawn and no `resume`, refused while the session remains; after at least two refusals the harness ends that session by its session id | G: a background read of `missing`, with a CSCB-parented `find-missing` after the leg's mark no later than it, and no `find-missing` from any other process; at least one CSCB `resume` of G's id, and a server-log line naming `ErrNoSessionId` on a resume of G no later than the first CSCB reuse spawn. H: no CSCB `resume` of its id; every CSCB-parented `spawn` of its id without `--reuse-finished` is the collision ladder's first spawn of an attempt, with its `ErrInstanceIdCollision` line. Each leg: every CSCB reuse spawn made before the harness began ending the session (at least two) has its refusal line before then, each UNAVAILABLE or CONFLICT (the class `classifyAdError` gives the error name the line names), apart from at most one in flight across that time, accepted either way; none succeeded before then; exactly one reuse spawn succeeded once the harness had ended the session; the row reads `waiting` with a session id (H's other than its first life's); CSCB makes no `delete`; at least one background read answered and none answered `ErrSpawnNotFound`, so the row was present throughout. Logged as `NOTE:` lines, not asserted: each refusal's error name and description (G's leftover met as CONFLICT, the retry at the latch re-check; H's session met as UNAVAILABLE while still stopping, the retry at the retry timer), the background reads' states in order, the posts at the persona's channel (for G, the held and cleared notices), the reuse's `pre_trust` value, each leg's CSCB calls of its id by verb, and agent-director's trail records naming G's id. Each leg ends with a plain `stop` and the harness ending the new life; scenario 18's legs follow (next row), then the three closing assertions. From AD 0.18.0 the observer reads the store and the missing tick is attributed to a CSCB active read or find-missing call. | Stub modes `silent` (G's first life and its leftover) and `startup-trust` (G's new life, H's lives); `stub_type_line` with `STUB_EXIT_SENTINEL`; `seed_leftover`, `ad_store_id`, `ad_owner_label`, `ad_pane_label`, `set_remain_on_exit`, `repoint_symlink` and `end_session`; H's `claude_config_dir` a symlink under `SCENARIO_ROOT` to one of two directories, each holding a `.claude.json` of `{}`; agent-director's default settings, no `config.toml` (G from `adGraceMs` of the defaults); `health_check_interval` 0, `session_restart_delay` 0 and `resume_enabled` true in `config.json`, rewritten with the last-applied record moved aside before each leg; the release start (`SCENARIO_AD_START` unset); live starts against the Slack stub; the harness runs no `find-missing`; values from `fixtures/fmk-texts.ts` |
| 18 | `test-19-fmk-reuse.sh` (legs J and K, after scenario 12's legs) | Two legs, each with its own persona, whose first life comes up (`waiting`) and is messaged: the harness reads the life's session id and `cwd` (`get`), checks that no transcript is at the path agent-director's `resume` looks for that session under the persona's `claude_config_dir` (`<CLAUDE_CONFIG_DIR>/projects/<slug of the cwd>/<session id>.jsonl`), types a first message (`stub_type_line`) and waits for the transcript there, so the old session would be resumable if CSCB resumed it. J, removed and re-added: the operator removes J from `config.json` (no persona left) and confirms the apply by renaming the pending file to the apply file (README "Reload"), checked to be absent before the edit; then a plain `stop`, a start with no persona, and the operator adds J back with the same key, working directory and `claude_config_dir` and confirms the apply. K, `credentials_file` changed: the operator points K's `credentials_file` at a second credentials file and confirms the apply, a destructive modify | Each apply's `reload-applied` line after the leg's mark, for its counts (J's removal 1 removed, J's re-add 1 added, K's change 1 destructively modified). J after the removal: J's session ended (the teardown's kill, the tmux shim in `log`), the retired-key record gives J's key the cause `removed`, and J's row is present. K after the change: the retired-key record's cause for K's key, when it still has an entry, is `destructive-modify` (by then the new life may have begun and the entry been cleared). Each leg: the row reads `waiting` with a session other than the old one; the first CSCB-parented `spawn` of the persona's id after the re-add's or change's mark carries `--reuse-finished`; a harness `get` shows the old session neither as current nor in `prior_sessions` (an array); from the removal's or change's mark on, no CSCB `resume` of the id, and CSCB makes no `delete`. Logged as `NOTE:` lines, not asserted: the messaged row's `jsonl_path` and `transcript_status`, the persona's CSCB spawns after the mark (how many carry `--reuse-finished`), its CSCB calls by verb, the new life's `transcript_status` and `prior_sessions`, and a destructive modify's retired-key entry already cleared. Each leg ends with a plain `stop` and the harness ending the new life with the exit sentinel; the three closing assertions follow. From AD 0.18.0 the background lifecycle observer reads the store instead of issuing active gets. | Stub mode `transcript-on-first-message` for every life of J and K; `stub_type_line` (the message, and `STUB_EXIT_SENTINEL`); tmux-shim `log`, so a teardown's kill succeeds; J's and K's `claude_config_dir` the scenario HOME's `.claude`, the directory the stub writes every transcript under, holding a `.claude.json` of `{}` (agent-director records no `jsonl_path` for a transcript written after SessionStart, and its `resume` then looks under `<CLAUDE_CONFIG_DIR>/projects`); K's second credentials file written at run time with its own fake token pair under its own label, which the Slack stub answers ok; agent-director's default settings, no `config.toml`; `health_check_interval` 0, `session_restart_delay` 0 and `resume_enabled` true in `config.json`, the first life's config written with the last-applied record moved aside while the server is stopped, later edits made on the running server and confirmed by the apply file; the release start (`SCENARIO_AD_START` unset); live starts against the Slack stub; values from `fixtures/fmk-texts.ts` (the pending and apply files' suffixes, `reloadAppliedLogLine`, `retiredKeysPath`, `RETIRED_KEY_CAUSE_REMOVED`, `RETIRED_KEY_CAUSE_DESTRUCTIVE_MODIFY`) |
| 9 | `test-21-fmk-teardown.sh` | First launch: with no existing scenario tmux socket/server and no prior CSCB tmux calls, inject fake `SLACK_BOT_TOKEN` and `GH_TOKEN` through `SCENARIO_START_ENV`. Require CSCB-parented creation, then check global environment names only: no Slack credential name or `_CLI_DAEMON_CHILD`, and `GH_TOKEN` present. Then `clean_restart --server`, `clean_restart <bot>`, a bare `clean_restart` and `stop --stop-bots`, each run as a CLI command through `cscb_run` (so its calls count as CSCB's), every leg with its own personas, put in `config.json` while the server is stopped with the last-applied record moved aside. Precheck legs: A and B up (`waiting`); the harness respawns A's worker pane with a `sleep` (`respawn_worker_pane`), so the release's one-line `read-pane` of A answers CONFLICT ("the agent's pane was not found") while A's row stays live and B is untouched. Changing A's `launch_token` is not used: it makes `read-pane` read a leftover's pane, so the precheck would pass. Teardown-failure legs: C and E up; tmux-shim `fail-kill` (no target list) set just before the command; the stub ignores `pause`'s `/exit`, so each pause times out (30 s) and escalates to the kill, whose `KILL_RETRY_TRIES` tries each answer `ErrTmuxKillFailed`. Precheck legs, teardown-failure legs and the not-restarted leg run `clean_restart --server`. Not-restarted leg: F and G up; the list-refusing stand-in swapped in behind the shim; `fail-kill`; `clean_restart --server`, whose answer check's `list` tries are refused. Pending-persona leg: D under `unrecognised-dialog`, its row `pending` with a launch start at a dialog CSCB never answers; `stop --stop-bots` (run before G has passed since D's launch start; the script fails otherwise); then D's directory switched to `startup-trust` and a start. Named-restart leg (last): R's stub in `exit-on-pause`, so the pause's `/exit` ends its session as Claude Code does (SessionEnd, then exit) and both its lives report in at once; R and K up under a `session_restart_delay` of `NAMED_RESTART_DELAY_S` (`CLEAN_EXIT_RELAUNCH_DELAY` + 30 s, the clean-exit relaunch's bound `NAMED_RELAUNCH_BOUND_S`, + 60 s, so the server's ordinary restart can't land inside that bound), each stub's MCP session registered; a bare `clean_restart`, then `clean_restart <R's key>`; setup fails unless `NAMED_RELAUNCH_BOUND_S` is inside the CLI's relaunch wait (`cleanRestartRelaunchWaitMs` of that delay) | Precheck legs, for each command: it exits non-zero; its output holds one precheck failure line naming A, its key, its session and CONFLICT, the description holding `CONFLICT_PANE_NOT_FOUND_PHRASE`, no such line for B, and "nothing was stopped" once, as its last line; A's failure line in neither `server.log` nor `startup-errors.log`; the bot server's PID unchanged and running; at least one CLI-parented `read-pane` of A and no CLI-parented `pause` or `kill`. A's and B's rows are unchanged in the compared fields (`t21_row_snapshot`, a harness `get` before and after). Then the harness ends A's session by its session id (`end_session`), and a harness `read-pane` of A answers `ErrTmuxCaptureFailed` (GONE). Teardown-failure legs, for each of C and E under each command: each kill try's per-try line answers `ErrTmuxKillFailed`, with exactly `KILL_RETRY_TRIES` CLI-parented kills of its id; its failure line printed once, followed by the ordinary alert for the CLI-teardown route, each appended once to `server.log` (and, under `clean_restart --server`, to `clean_restart.log`), and one `persona-kill-failed` entry holding both; two such entries per command; the last line counting 2; exit non-zero; no CSCB `delete`, both rows present and both sessions still there. After `clean_restart --server` the bot server runs with a new PID; after `stop --stop-bots` it is gone, with no `server.pid` and no server started after the command's mark. Not-restarted leg: a harness `list` is refused and a harness `version()` and `get` answer through the stand-in; no precheck line; F's and G's UNAVAILABLE teardown failure lines; exactly 3 CLI-parented `list` calls carrying the `service` label, with one failed answer-check line per try in `clean_restart.log`; no bot server running and none started after the mark; exactly one not-restarted alert naming F and G, in the command's output, once in `clean_restart.log` and once in `server.log`, recorded as one `clean-restart-not-restarted` entry with the same text; the last line counting 2; exit non-zero; no CSCB `delete`; both rows present. Pending-persona leg: `stop --stop-bots` exits 0, its output holding one escalation line for D carrying `ErrSpawnNotPausable`, with one CLI-parented `pause` and one `kill` of D; the server and D's session are gone. After the next start D's row reads `waiting` within G + `UNAVAILABLE_RETRY_CEILING_S` + 120 s (at least 300 s); no CSCB `kill` of D after that start; no harness `find-missing` in the whole run; exactly one `ad.find_missing.tick` in agent-director's trail marking D's row `missing` from `pending`, with a CSCB `find-missing` at or before it; exactly one launch record for D after the start's mark (`ad.spawn.reused` or `ad.resume.moved_to_pending`), not before that tick. Named-restart leg, the bare call: exit 2; its output the usage line alone (`CLEAN_RESTART_USAGE`); no CLI-parented agent-director call; the same bot server running and none started after the mark; R's and K's rows unchanged in the compared fields (`t21_check_untouched`), their sessions and panes unchanged, with no CSCB `pause`, `kill`, `spawn` or `resume` of either. Then `clean_restart <R's key>`: exit 0; `CLEAN_RESTART_NAMED_BOTS_LINE` once in `clean_restart.log`; exactly one teardown line for R there, its clean-exit line or its next-life line (`teardownNextLifeAfterPauseLine`), and none for K; R's relaunched line (`cleanRestartRelaunchedLine`) once in the output and once in `clean_restart.log`, none for K; no `stopping server` line; the same bot server PID running and none started after the mark; exactly one CLI-parented `pause` of R and no CLI-parented `kill`, `spawn` or `resume` of it, with at least one `spawn` or `resume` of R by the bot server; R's row back to `waiting`; in agent-director's trail exactly one record of R reading `ended` and exactly one launch record (`ad.spawn.reused` or `ad.resume.moved_to_pending`), 0 to `NAMED_RELAUNCH_BOUND_S` after it; the server's clean-exit relaunch line (`cleanExitRelaunchLine`) for R once in `server.log`; R's new MCP session registered; K untouched, with no session-disconnected line for it. Logged as `NOTE:` lines, not asserted: each leg's CSCB calls of its ids by verb, D's row state after the kill, the restarted server's PID and R's session ids before and after. Ends with the three closing assertions. From AD 0.18.0 the precheck uses `ad_store_no_agent_pane` to keep the worker alive, snapshots and state polls read the store, and the pending-persona missing tick must be attributed to this bot server's active read or find-missing call. | tmux-shim `log` while personas launch, `fail-kill` (no target list) for the teardown-failure and not-restarted legs' commands, `log` again before the pending-persona leg; stub modes `at-once` (A, B, C, E, F, G, K, and D's recovery), `manual-start` (D) and `exit-on-pause` (R); `respawn_worker_pane` and `end_session`; the list-refusing stand-in (`swap_ad_binary <path>`, then `swap_ad_binary release`); agent-director's default settings, no `config.toml` (`[pause] timeout_seconds` 30; G from `adGraceMs` of the defaults); `health_check_interval` 0, `session_restart_delay` 0 (`NAMED_RESTART_DELAY_S` for the named-restart leg) and `exit_timeout` 5 in `config.json`; the release start (`SCENARIO_AD_START` unset); live starts against the Slack stub, and the CLI commands with `SLACK_DRY_RUN` unset; values from `fixtures/fmk-texts.ts`; agent-director's trail (`ad-trail.jsonl`) for its marks and launch records |
| 5 | `test-17-fmk-launch-pending.sh` | test-17's first leg (`leg_launch_pending`) | AD row/refusal, pending grace/bound and lifecycle assertions; no automatic startup answer. |
| 11 | `test-17-fmk-launch-pending.sh` | test-17's fourth leg (`leg_fail_create`) | A failed fresh spawn, test-17's fourth leg (`leg_fail_create`): a persona with no row, whose plain spawn under the tmux shim's `fail-create` ends in `ErrTmuxSessionCreate`, leaving a `pending` row with a launch start, the only `pending` row before G. The bot server's one launch call while the shim is in `fail-create` is that plain spawn (no `--reuse-finished`). It runs no `find-missing` between the launch start and G; its own pending-row run from G marks the row `missing` (one pending-row rule round line naming the run `PENDING_ROW_RUN_MARKED_MISSING` and its get `missing`, no later than the next launch), and the persona's next launch comes only after that `find-missing` and a bot-server `get` of the row between the two; a harness read of `missing`, when one catches it, comes after that run. No `kill` of the row from any CSCB process, and no `find-missing` in the leg from any process but the bot server. No post holds "dispatcher bug" (the whole recorded post, case-insensitively); at most one post holds the spawn-failure notice's first line, and that one holds the notice's head for `ErrTmuxSessionCreate`; no other post (no cap, alert or stuck-launch post). The row reaches `waiting` and the persona's session is registered. Whether the counted failure posted a spawn-failure notice is recorded, not asserted. From AD 0.18.0 harness observation and pending selection read the store; a CSCB active read may make the missing mark and relaunch directly without find-missing or a pending-row rule; the mark must belong to the bot server before the next launch, and an observed `get: missing` rule line and its get must precede that launch. | `health_check_interval` 0 (the failure arms the retry timer at once, so no tick is needed). Its own state dir and Slack stub; one persona with no row and no dialog delay. The tmux shim set to `fail-create` before the start, and set back to `log` by the harness once `server.log` holds the plain spawn's `ErrTmuxSessionCreate` line for the persona; at least one `new-session` call reaches the shim in `fail-create`. The harness runs no `find-missing`: the persona is not latched, so CSCB's own pending-row runs mark its row. The harness reads the row every 1 s until it is live, bounded at G + `UNAVAILABLE_RETRY_CEILING_S` + 40 s from the launch start, and before G follows each `pending` read with `list --state pending`. agent-director at its defaults (no `config.toml`). Posts read from the Slack stub's record. G, the retry timer's ceiling, the pending-row rule's log head, `PENDING_ROW_RUN_MARKED_MISSING`, the spawn-failure notice's head for `ErrTmuxSessionCreate` (entry `spawnFailureNoticeHead`, from `spawnFailureNoticeText`) and the persona's retry-timer line head (entry `unavailableRetryLineHead`, for the recorded lines) printed by `fmk-texts.ts` |
| 13 | `test-17-fmk-launch-pending.sh` | test-17's fifth leg (`leg_still_stopping`) | A paused bot's immediate `resume` meets a worker still stopping, test-17's fifth leg (`leg_still_stopping`). After a health tick's read of persona S, the harness pauses S: the `pause` returns within its bound of that read, the row reads `ended` with its `session_id`, and the worker's tmux session and pane process still run. The bot server then resumes S inside the stopping window from the pause (what scheduled the resume is recorded, not asserted), and agent-director refuses it: exactly one server.log refusal of S's `resume` carries `STILL_STOPPING_PHRASE` (UNAVAILABLE), followed by exactly one post-UNAVAILABLE get line and exactly one bot-server `get` of the row between the refused `resume` and that line. Once the harness releases the worker, its session ends, and the retry timer's first retry after the refusal comes after the release and the session's end; the second `resume` follows that retry within its slack, before the next tick's read and before the row reads `waiting` again: the success is a retry's, not a tick's. Exactly two bot-server `resume`s of S after the pause; no reuse spawn or `kill` of S from any CSCB process (each `resume` follows its ladder's plain spawn, which collides with the row: recorded, not asserted). The row reads `waiting` with the same `session_id` and the resumed stub's session is registered. No post from the pause on: none holds S's tmux-unresponsive onset or the spawn-failure notice's first line, and there is no alert or other post (a single refusal that clears by the next tick posts nothing); these record checks run again once the server has stopped (shutdown ends every episode silently, so any post the next tick's onset check made is in the record by then). No server.log line after the second `resume` names S with a reconnect, relaunch, restart scheduling or not-connected text | AD row/refusal, grace/bound and lifecycle assertions; startup dialogs require a human/test operator answer. |
| 21 | `test-24-fmk-stuck-launch.sh` | test-24 (`leg_own_stuck_launch`, then `leg_other_process`) | AD row/refusal, pending grace/bound and lifecycle assertions; no automatic startup answer. |
| 22 | `test-25-fmk-pre-trust.sh` | test-25 | Pre-trust diagnostics and b.o72 default/custom config-dir env isolation; no automatic startup answer. |
| 10 | `test-22-fmk-wrong-server.sh` | Part A: two harness `find-missing` runs (`ad_capture`) while the persona's worker runs, one with `TMUX_TMPDIR` set for that call only to an empty directory under `SCENARIO_ROOT`, one with `TMUX` set for that call only to a second tmux server (`start_second_tmux_server`). Part B: the harness's one store statement (`ad_store_mark_finished <id> missing`, scenario 10 part B's), made once the session is older than the larger `[tmux]` minimum; then the bot server restarted without teardown (a plain `stop`, then `start`), whose bring-up makes a plain `spawn` (agent-director answers `ErrInstanceIdCollision`) and then a `resume`; the latch re-check's probe; the human's finished-row kill, `ad_kill_include_finished` (agent-director-admin's `kill-finished`) from the scenario's own shell; the re-check after it | Part A: each run exits 0 with an `ids` array that does not hold the persona's instance id, logged with the scenario's shell as parent, and the prefix assignment does not outlive the call; the script does not check that each run saw the other environment (the shim logs arguments and parent, not environment). Then the row still reads `waiting` and the worker runs, and over one re-check interval and 5 s more no CSCB process makes a `resume`, `spawn`, `kill`, `read-pane` or `send-keys` for the persona, nor any `find-missing`; no post and no latch or relatch line (`conflictLatchSetLineHead <key> latched` and `relatched`). That hold is a no-trigger window: nothing in it would make CSCB call for the persona (no health tick, no latch, no restart), so its no-call checks cannot fail on their ownA's "CSCB does nothing" rests on the two runs' `ids` checks and on the row still reading `waiting` with the worker running after them, and the hold only shows that nothing follows. Part B, the latch: the new bot server's `resume` meets the own-id CONFLICT (`CONFLICT_OWN_ID_PHRASE`); an UNAVAILABLE line carrying `STILL_STOPPING_PHRASE` or `STILL_STARTING_PHRASE` may come before it, and none after (the wait past the starting-session bound means none is expected); the persona latches with `LATCH_CASE_OWN_ID` (its latch line: the printed `conflictLatchSetLineHead <key> latched`, the case, then agent-director's description carrying `CONFLICT_OWN_ID_PHRASE`); exactly one post, carrying in order the persona prefix with `CONFLICT_NOTICE_FIRST_LINE_HEAD` and the quoted session name, `conflictCaseSentence`, `CONFLICT_NOTICE_POINTER_LINE` and `CONFLICT_NOTICE_HUMAN_ONLY_LINE` (`src/conflict-latch.ts`), with no session-ending command form in its CSCB-authored lines (`sessionEndingCommandsIn`). The held latch, over two re-checks: each window holds exactly one `status` and then one `read-pane --n-lines` `PROBE_PANE_READ_LINES` by the bot server (`version()` left out), each round logs its round line, printed whole by `latchRecheckRoundLine` with `RECHECK_STEP_TABLE`, `RECHECK_CALL_PROBE` and the answer `still-latched (pane)` (composed inline by src/session-manager.ts runLatchRecheckRound from `RECHECK_VERDICT_STILL_LATCHED` and `PANE_READ_PANE`), no further post, the worker runs and the row reads `missing`. The kill: `kill_sent` true, the session and worker gone, and the row unchanged: every column after the kill holds its value from before it (`_scenario_row_diff_check`, whose failure names each changed column with its values before and after). The clear: from the second re-check to the first `resume` after it, exactly `status`, the one-line `read-pane`, `find-missing` and `resume`, once each; the round logs its round line, printed by `latchRecheckRoundLine` with the call `<probe>+find-missing+<resume>` (`RECHECK_CALL_PROBE`, `RECHECK_CALL_RESUME`) and matched up to the answer's `probe-cleared (gone);` (composed inline by src/session-manager.ts from `PANE_READ_GONE`, agent-director's `ErrTmuxCaptureFailed`); the row reads `waiting` again; the second and last post of part B is exactly `formatPersonaNotice` of `conflictRecoveryText` with `LATCH_RECOVERY_REASON_RETRY_NOT_REFUSED`; once that post has settled, the whole window from the second re-check holds exactly one CSCB `resume` of the instance id and exactly one CSCB `find-missing`. Close: one finished-row kill in the shim log, the harness's, parented by the scenario's shell; no CSCB `kill`, and no CSCB `spawn` from the latch on | tmux-shim `log`; the stub's `startup-trust` hold (`STUB_MODE_STARTUP_TRUST`); `health_check_interval` 0; `agent_director_poll_interval_ms` at its allowed maximum (`MAX_AGENT_DIRECTOR_POLL_INTERVAL_MS`, src/config.ts), so the permission poller's `list` calls do not fall in the counted re-check windows; the `[tmux]` table (`write_ad_settings`) with `stopping_window_seconds` 30 and `starting_session_seconds` 60, each at its minimum from `AD_SETTING_MINIMUMS <key>` (src/ad-settings.ts). Every text, phrase, label, interval, line count, latch line head and round line from `fixtures/fmk-texts.ts`; calls read with `cscb_ad_calls_between` / `cscb_ad_count_between` between `ad_shim_mark` marks, posts with `slack_record_mark` and `slack_label_posts`. Runs about ten minutes |
The reconnect guard uses a fresh AD `waiting` row; no native pane is read.

### Delivery-specific regression fixtures

`assert_paired_boot_templates` requires each recorded server lifetime's boot
pair in `busy_send` then `typed` order and each later applied-refresh pair in
`typed` then `busy_send` order, with exact Template names/deliveries and no
incomplete or extra calls. Pairing and reload-window consumption use PID plus
process start identity with the matching state binding; a reused numeric PID
starts a separate boot sequence.

Reload order requires position windows in the same AD shim file, captured
immediately before actual confirmation and immediately after observed completion.
Both calls must fit one uniquely matching window (`> before`, `<= after`), and
each window authorizes at most one pair. Timestamp-only overlap and missing,
split, overlapping, reused or foreign windows fail.

Confirmation cuts use `_scenario_reload_mark` to acquire the AD shim log
inode's shared lock, verify the path's inode and count a complete, stable
newline-terminated prefix through that descriptor after any active writer
releases its lock. An unterminated tail or any failed cut rejects the window.
This guarantee belongs only to `confirm_reload_with_marks`; the general
`_scenario_log_mark`/`ad_shim_mark` primitive is unchanged.

Both Test 26 confirmation sites use `confirm_reload_with_marks`, keeping the
original `wait_for_log`/`wait_for_count` arguments, counts and wait bounds.
Only successful confirmation/observation with one fresh same-state
`reload-applied` and unchanged live PID/start publishes a window, without
synthetic AD calls. Durable application precedes refresh and final
`reload-applied` follows it; server-log timestamps do not prove reload order.

`real-reconnect-proof.test.ts` drives the actual helpers with inert observations:
marks admit a valid same-millisecond completion, while completion before the
final call or after the next pair starts fails even within that millisecond.
Controls also admit separate boot/refresh pairs for two lives sharing a PID
and reject one life's window for the other. Boot setup adds no allowance to
delivery or cadence budgets.

Deterministic concurrent partial/complete-row controls in
`real-reconnect-proof.test.ts` use inode-lock/FIFO handshakes: completing a
partial row or appending complete rows while holding the writer lock puts
those rows before the cut; abandoning an unterminated row fails without a
numeric cut. Before/after-cut failures publish no window, and a failed
before-cut leaves the pending file unconfirmed. These inert controls use no
sleep or timing race.

The original key/receipt fixtures explicitly select Typed in Tests 15/21/23/28/69,
Test 18's old wedge portion, Test 17 scenario 13, Test 26 S and Test 42's delayed
legacy receipt proof. Test 18's covered refuse/restore cycle, Test 26's other
personas and Test 72's two routes remain distinct; successful covered pause
verifies process exit and has no Typed successful-pause/live-worker counterpart.

The separate covered legs retain these boundaries:

| Script | Covered counterpart after original Typed checks |
|---|---|
| 21 | Actual refused/uncertain shutdown and checked-kill refusal preserve exact partial CLI results, retained rows, healthy-peer recovery and failed stop versus clean_restart server outcomes. Uses AD's default 30-second pause budget without a pause/settings override; added native cost is unmeasured. |
| 23 | At least two read-only provenance-hold rounds at the existing cadence, then authority clearance and same-Conversation conditional pause/Busy Send resume with one replacement worker. |
| 28 | External target rename requires full covered recovery or two positively observed target rechecks through a still-current ownership hold, at inherited cadence with own-server get/status calls. Empty windows and an already-connected peer are insufficient; clearance before/during observation requires the target's own readiness/MCP and complete conditional-pause/explicit-Busy-Send/same-Conversation/one-replacement proof. Peer progress, retained Typed sibling and unrelated-session safety remain separate. |
| 42 | Stub: deterministic covered reconnect, ordinary head acceptance, exact AD Final/durable receipt and registered-hook working/idle_screen; both timings retain a held idle head with one stuck log/Slack notice, no early alert, FIFO and no resend. Native Test 105 owns held-copy/seed-Stop overlap; the stub supplies no native custody proof. |
| 69 | Stub: counted own instance/message `unknown-untyped` fault before AD admission, actual unknown lookup and one durable intent; no real held-copy claim. Retain local abandonment/history/reaction/notice, no delivered record/reminder/retype/cancel, successor completion/intake and reconnect/repeat-CLI/final-stop checks. Native Test 106 owns retained-copy custody/native intake, including the zero-or-one later copy limit. |

Suspension fixtures establish recorded launch identity during setup: instance,
native/tmux session, launch token, worker PID/start and pane PID/start/ID. Match
the private pane/session and launch/store labels, recorded start, current-user
process ownership and private cwd before signaling; never adopt a sampled PID/start.

Shared setup seeds each private token's actual configured channel memberships
and waits for every persona's membership-complete barrier before work is pushed.
Covered Test 21/28 peers use distinct non-prefix keys validated through the
production resolver. Lifecycle snapshots append verified
`fixture_process_identity` from guarded store/process/private-pane ownership
evidence bound to the get row; they never assume AD get exposes PID.

STOP and CONT use that same identity with release registered before suspension.
A later AD read failure does not block release of an otherwise verified owned
worker; replaced process identity forbids CONT. No process environment or
terminal content is inspected.

The `covered-regressions.test.ts` suite includes inert identity/signal,
hold/recovery and no-AD-timer controls; see [the fixture contracts](../docs/testing-guide.md#covered-regression-fixtures).
These unpaid controls provide no native RC verdict or measured runtime; Test 28's
two-recheck held branch retains default cadence and its added cost is unmeasured.

Test 18's covered restoration uses one plain collision probe, one conditional
pause, one explicit `busy_send` resume and exactly one replacement in the same
native Conversation. Only its FIFO-drain proof permits identified confirmed
`steer_turn` submissions by default; retain refused-window silence, peer service and no raw
keys/kill/delete. Preserve leak-checked calls and before/drain/after snapshots
under `/test-results/test-18-covered-restore/` on success/failure; original Typed
retained-worker/zero-resume assertions remain separate.

Test 21's original C/E and covered legs wait for new MCP connections and then
passively require the restarted server's outstanding shim calls to finish before
the next teardown experiment. The barrier binds `end-v1` completion records to
original byte offsets, PID, server PPID and exact start; missing, foreign,
duplicate, malformed or partial evidence cannot settle it, and it makes no AD
call. Timeout holder/snapshot evidence is retained in
`/test-results/test-21-reconnect-holders.json`; exact counts/outcomes and bounds
stay intact, with no pause retry, new sleep or `ErrInternal` acceptance.

Test 42 also runs a real CSCB server against the AD shim’s `held_idle` mode
under both Busy Send timings. The shim admits one head and retains its
non-final `held` / `readiness_unknown` Result while projecting `waiting`.
A startup-verified 8,000 ms stuck override bounds the case: the first held
lookup and successor acceptance precede a timestamp-checked no-alert observation;
the case then waits at most 25 s for one head-bound `covered-held` log and one
Slack notice. Three further observed lookup polls must leave exactly one
notice/log, one send and two undelivered queued items. Both timing failures
are collected before the script fails on the unfixed base. Each timing runs
in a separate Bash process with its own scenario HOME/store and cleanup trap,
so setup errors and implicit assertion failures also leave the other timing
runnable. The parent records both exit statuses and fails if either failed.
Token labels remove the timing separator to satisfy the real alphanumeric
fake-token rule; persona names and per-timing evidence directories retain
the timing. Host controls use the shared stub client and fixture-owned
explicit `--confirmed-delivery=true` encoding; they reject false/missing/malformed
confirmation, wrong send mode and missing custody IDs. Test 42 alone qualifies
the actual client serializer inside the image, decoding the caller-filtered
shim arguments to require one explicit true flag and one send. Message text
that resembles a flag cannot satisfy that check. Per-timing logs,
Slack records, journals and shim custody are leak-checked and retained under
`/test-results/test-42-fmk-displayed-current-covered-held-idle-next_step/`
and the corresponding `after_turn/` directory. This proves server reporting
and FIFO behavior against synthetic AD facts; native wake qualification
belongs to the real-agent tests. Added elapsed time is unmeasured; the
duration table retains its last recorded measurement.

Covered failure evidence is retained before cleanup under
`/test-results/test-18-covered-wedge/`,
`/test-results/test-21-fmk-teardown-covered/`,
`/test-results/test-42-fmk-displayed-current-covered/` and
`/test-results/test-69-fmk-abandon-head-covered/`; see the
[fixture evidence contracts](../docs/testing-guide.md#covered-regression-fixtures).
Test 21 binds TERM readiness to the established PID/session and requires the
exact nonzero `ErrSpawnNotPausable`, `cause=exit_uncertain`, `signal_sent=true`
answer, retaining original output/status and launch/claim/process evidence;
its readiness cap changes no product timer or C/E outcome.

Test 20 retains failing stage, public release record and directory/file mode
diagnostics under `/test-results/test-20-historical-assets/`, with unchanged
paths, pins and acquisition/install behavior.

Test 72 counts actual worker Launches separately from at most one refused plain
collision probe before a nonfresh Launch. Probe and Launch retain explicit
delivery/Template checks, and the probe needs one extra exact own-persona
collision diagnostic; decoded `--reuse-finished` and every equals form are
rejected, including quoted arguments. Direct resume is valid; exact worker
count/session and unique native `--resume` argv reject fresh fallback.

Test 24's passive failure snapshot runs through `on_before_cleanup`, before
teardown alters its row. Best-effort preparation/collection records handled-key
counts, bounded lifecycle/hash/length/exit metadata, SessionEnd dispatch/return
separately from AD application outcome/reason, and a safe final authoritative
row or unavailable status; no raw input, settings, hook argv or environment dump.

Unavailable cursors/counts remain unavailable, not zero. Diagnostic failures
cannot prevent the original one sentinel send, alter/skip either original
barrier or replace their failure status; missing evidence proves neither
native consumption nor an AD defect. The frozen-RC native run must prove the
unchanged barriers and retain code/package, runtime/client and native identities,
per-invocation verdicts and evidence locations. Add or refresh new/changed-script
durations only from those retained measurements.

### Scenarios 8, 23 and 24 (Tests 20 and 26)

Each fmk scenario of the handoff's scenario list (HO §7) is one script. Its
header comment is its full statement: the legs, the binary behind the shim
at each step, the waits and their bounds, and each matched value with the
`src/` export or function it comes from. Test 0 is the harness's self-check,
not a scenario.

| HO §7 scenario | Script | Requirement |
|---|---|---|
| 8 | `test-20-fmk-old-binary.sh` | (22, 23) |
| 23 | `test-20-fmk-old-binary.sh` (legs 23a to 23c, after scenario 8's) | (11) |
| 24 | `test-26-fmk-timing-settings.sh` | (84) |

#### Scenario 8: test-20

Test 20 checks all three serving floors and retains its client-minimum/hold controls.
Its actual 0.18.8 refusal leg uses a separate fresh contained HOME/store and
verified downloaded binary/admin/installer, independently of the image's current
executable. It keeps the current client so this branch's new
imports load. Exactly one `ad-below-agent-delivery-floor` record names 0.19.0
and the joint install; version probes only, no Bot/session/Slack service, and
the parent current runtime is verified afterward. No stand-in supplies this
actual historical-runtime proof. The published-release run must prove this refusal and
parent-runtime restoration; retain code/package, current runtime/client and
historical binary/admin/installer identities with the per-invocation verdict
and evidence location in the gate records.

The contained `codex-start` and `codex-runtime` legs use an Agent Delivery-floor stand-in that passes the native and older CSCB floors but fails Codex Bots. They match `buildBelowCodexBotsFloorMessage` exactly for the reported version/path and startup/runtime mode. Startup permits version probes only, with no new worker/session or Slack service; runtime records one `ad-below-codex-bots-floor` refusal and one nonzero stop, with unchanged session-touch counts, worker, session and row. Both restore the selected runtime. These stand-ins complement the retained real historical-binary leg; they do not qualify a native Codex Bot.

The remaining legs run in fmk mode on the selected release, with one persona, P, whose
working directory selects the stub's `at-once` mode, and the Slack stub
recording. CSCB's config sets `health_check_interval` 0 (no health tick
relaunches P), `resume_enabled` false (P's finished row comes back only by a
reuse spawn), `exit_timeout` 5 and `agent_director_poll_interval_ms` 3600000
(the permission poller's `list` calls stay out of the shim's log). These are
the only delays set, all CSCB's own, through its config. agent-director runs
at its default settings: the scenario HOME's agent-director settings file
(the package's `AD_SETTINGS_RELATIVE_PATH` under HOME) carries no table named
as the package's `AD_TMUX_TABLE`, and set-up fails if it does.

The daemon is not the script's child, so its exit status is read from the
CLI's start report (8a) or, for a re-check stop (8c, 8e), from its shutdown
line naming the re-check, the one path that exits with
`AD_VERSION_RECHECK_STOP_EXIT_CODE`. Set-up checks that the printer's
`AD_VERSION_RECHECK_STOP_EXIT_CODE` is non-zero, so that line stands for a
non-zero exit.

The harness finishes P's row (`ad_store_mark_finished <P> ended`, then
`ad_kill_include_finished`, in 8d and 8e) only once tmux reports P's session
302 s old: the longer of agent-director's default starting-session bound
(300 s) and default stopping window (90 s), both printed from
`DEFAULT_AD_SETTINGS`, plus 2 s. `ad_store_mark_finished` needs the session
older than the stopping window and agent-director-admin's `kill-finished`
needs it past the starting-session bound. That wait is bounded by 332 s
(the age plus 30 s). In 8d P's session is already older than that; in 8e,
with the server stopped, the wait lasts about 300 s for the session the 8d
reuse spawn made. Test 20 runs about 18 minutes.

The shim stays at the standard path throughout, apart from the not-found
step; every other change replaces only the binary behind it:

| Leg | Behind the shim, in order |
|---|---|
| set-up | the selected current runtime (committed base 0.22.0; a candidate overlay when one is given) |
| 8a | 0.10.0 (`swap_ad_binary 0.10.0`), then the release |
| 8b | the release; nothing at the standard path (`hide_ad_install` moves the shim and the binary aside, and no `agent-director` is on the server's PATH); the stand-in reporting no parseable version (`restore_ad_install_with_stand_in unparseable pass`); the release |
| 8c | 0.10.0, then the release once the server has stopped |
| 8d | the passing wrapper (`install_ad_stand_in <next-patch-above-floor>-rc.1 reject`), then the release |
| 8e | the release; the below-floor stand-in (`install_ad_stand_in <0.10.0's version> reject`) once the start-pass launch has failed; the release once the server has stopped |

The legs run in order, each on the state the one before left:

- 8a, refused start. With 0.10.0 behind the shim (its version read with a
  harness `version` call and kept for 8e), a live `start` fails: the CLI
  reports the daemon's non-zero exit, and exactly one
  `ad-system-install-too-old` entry equals the startup form of the client-minimum message
  for that version, the client minimum and the binary's path, with its one server-log line. The
  start makes no spawn, resume, kill, `kill-finished`, delete or pause call,
  no new tmux session and no new Slack stub record line (no Slack
  connection).
- 8b, a re-check that cannot run. P launches on the release and reports in;
  its row (state, `row_version`, pid) and session are recorded. With the
  install hidden (`ErrSystemInstallNotFound`), one could-not-run line
  appears within the re-check interval plus 10 s, and no probe runs while it
  is hidden. With the shim back and the unparseable stand-in behind it
  (`ErrSystemInstallUnreachable`; a harness `version` call through it exits
  0 and reads no `.version`), and then with the release back, each next
  bot-server probe leaves that one line the only one and the server running.
- 8c, a swap stops the server. Within the re-check interval plus 10 s of the
  swap to 0.10.0 (`health_check_interval` 0), the server exits with its
  re-check shutdown line (a non-zero exit) and exactly one new entry, equal to the runtime form
  of the `ad-system-install-too-old` message (it carries the runtime re-check phrase and points to
  the debug skill), with its one server-log line. No CSCB kill,
  `kill-finished`, pause, delete, spawn or resume follows the swap. With the
  release back, P's worker process and session are alive and its row's
  state, `row_version` and pid are as 8b recorded. What CSCB's calls met while
  0.10.0 sat behind the shim (`ErrSchemaMismatch` on the migrated store) is
  printed, not asserted.
- 8d, the hold. The harness finishes P's row (`ad_store_mark_finished <P>
  ended`, then `ad_kill_include_finished`, agent-director-admin's
  `kill-finished`) and puts the passing wrapper behind the shim. The server
  starts: the start pass's plain spawn collides with P's finished row
  (`ErrInstanceIdCollision`) and launches nothing (its count is printed, not
  asserted), then exactly one reuse
  spawn carrying `--reuse-finished` gets `ErrInvalidFlags` and is directly
  followed by a bot-server probe (the immediate re-check). The server keeps
  running, one post to P's channel holds the Cannot launch alert whole, and
  P's row stays finished. Over the next timed re-check there is no further
  launch and no second post. Putting the release back is the version change:
  at the next timed re-check exactly one reuse spawn for P succeeds and P
  reads `waiting`, still with one alert and no delete. While the hold lasts,
  strictly after the rejected reuse spawn (its shim line's time) and before
  the timed re-check that read the new version, CSCB makes no kill,
  `kill-finished`, pause, delete, spawn or resume call, and P has no tmux
  session.
- 8e, the stop through the triggered re-check. With the server stopped, P's
  row finished again the same way and the tmux shim in `fail-create`, the
  server starts on the release: the gate passes and the start pass's reuse
  spawn fails. The tmux shim goes back to `log` and the below-floor stand-in
  goes behind the shim. P's next attempt is a reuse spawn made before the
  first timed re-check (the script fails saying so when it is not); its
  `ErrInvalidFlags` is directly followed by a bot-server probe, and the server
  exits with its re-check shutdown line (a non-zero exit) and exactly one
  more `ad-system-install-too-old` entry, the runtime form for 0.10.0's version and the client minimum,
  all less than the re-check interval after the gate. No CSCB kill,
  `kill-finished`, delete or pause follows, and P's row stays finished.

Why the legs are built this way:

- The server's effects come from its own reuse spawn of P, the persona with
  `resume_enabled` false and a finished row: at the start pass under the
  passing wrapper (8d), and at P's next attempt after a `fail-create` start
  pass under the below-floor stand-in (8e).
- `fixtures/fmk-driver.ts` runs its forced reuse of P (through `cscb_run`)
  under the passing wrapper only, in 8d. It runs in its own process, behind
  CSCB's startup gate, so it cannot stop the server or post an alert; its
  one `DRIVER:` line naming `ErrInvalidFlags` and CSCB's class for it shows
  the wrapper's rejection is a real `ErrInvalidFlags` through CSCB's
  production classification.
- The below-floor binary is a stand-in reporting 0.10.0's own version (read
  in 8a): a real 0.10.0 answers `ErrSchemaMismatch` on the migrated store
  before it parses flags, so it never answers `ErrInvalidFlags`.
- The passing wrapper reports the next patch above the Codex Bots floor
  with an `-rc.1` tag (currently `0.20.1-rc.1`). It passes the native client
  minimum and all three CSCB checks. Restoring the release changes the
  version string and ends the hold.
- With `reject`, the stand-in turns `--reuse-finished` into a flag the
  release does not define and hands the call to the release, so the release
  itself answers its `ErrInvalidFlags` envelope.
- Every re-check wait is bounded by the re-check interval plus a 10 s allowance (the
  probe, the shutdown and the script's polling), measured from the swap, and
  watches shim-log and server-log lines.

Matched values, each printed by `fixtures/fmk-texts.ts` from the installed
package (see The value printer):

| Value | Printer entry | `src/` |
|---|---|---|
| The Phase 1 floor | `PHASE1_FLOOR_VERSION` | `src/ad-version-gate.ts` |
| The Agent Delivery and Codex Bots floors | `AGENT_DELIVERY_FLOOR_VERSION`, `CODEX_BOTS_FLOOR_VERSION` | `src/ad-version-gate.ts` |
| The feature-floor class labels | `AD_BELOW_AGENT_DELIVERY_FLOOR`, `AD_BELOW_CODEX_BOTS_FLOOR` | `src/install-check-labels.ts` |
| Exact feature-floor startup/runtime messages | `buildBelowAgentDeliveryFloorMessage <version> <path> <startup\|runtime>`, `buildBelowCodexBotsFloorMessage <version> <path> <startup\|runtime>` | `src/ad-version-gate.ts` |
| The entry's class label | `AD_SYSTEM_INSTALL_TOO_OLD` | `src/install-check-labels.ts` |
| The client's actual minimum | `AD_CLIENT_MINIMUM` | `src/install-check.ts` |
| The client-minimum message, startup and runtime forms (including the startup instruction block) | `buildSystemInstallTooOldMessage <version> <path> <startup\|runtime>` | `src/ad-version-gate.ts`, `src/install-skill-pointer.ts` |
| The runtime re-check phrase | `RUNTIME_RECHECK_PHRASE` | `src/ad-version-gate.ts` |
| The re-check interval | `AD_VERSION_RECHECK_INTERVAL_MS` | `src/ad-version-gate.ts` |
| The re-check stop's exit status (checked non-zero) | `AD_VERSION_RECHECK_STOP_EXIT_CODE` | `src/ad-version-gate.ts` |
| The could-not-run line's prefix | `AD_VERSION_RECHECK_COULD_NOT_RUN_LOG_PREFIX` | `src/ad-version-gate.ts` |
| The settings file and its `[tmux]` table (the no-table check) | `AD_SETTINGS_RELATIVE_PATH` (under HOME), `AD_TMUX_TABLE` | `src/ad-settings.ts` |
| The Cannot launch alert's body | `INVALID_FLAGS_HOLD_ALERT_TEXT` | `src/invalid-flags-hold.ts` |
| The alert as posted for P | `formatPersonaNotice <P> INVALID_FLAGS_HOLD_ALERT_TEXT` | `src/persona-notifier.ts` |
| CSCB's class for `ErrInvalidFlags` | `classifyAdError ErrInvalidFlags` | `src/ad-error-class.ts` |
| agent-director's default starting-session bound | `DEFAULT_AD_SETTINGS tmux starting_session_seconds` | `src/ad-settings.ts` |
| agent-director's default stopping window | `DEFAULT_AD_SETTINGS tmux stopping_window_seconds` | `src/ad-settings.ts` |

Lines with no exported builder are matched by a fragment quoted from `src/`,
each with its source named beside it in the script: the start failure
(`src/cli.ts`), the re-check's shutdown reason (`src/server.ts`), and the
collision, reuse-failed and reuse-spawned lines
(`src/session-manager.ts`).

#### Scenario 23: test-20

Scenario 23's legs run in Test 20 after scenario 8's and before the three
closing assertions, on the same set-up, persona and config. They show that
CSCB launches on the next patch above the Codex Bots floor with a release-candidate tag, refuses the development
builds `0.0.0-dev` and `dev` at startup, launching nothing, and judges the
binary's version (the client's `binaryVersion`), never the client's package
version. Each stand-in goes behind the shim with
`install_ad_stand_in`, whose own shim check runs after each install, and
the release goes back with `swap_ad_binary release` after each leg. The
three legs take a few seconds of Test 20's run.

| Leg | Behind the shim, in order |
|---|---|
| 23a | the stand-in reporting the next patch above the floor with a release-candidate tag (`install_ad_stand_in <next-patch-above-floor>-rc.1 pass`), then the release once the server has stopped |
| 23b | the stand-in reporting the client's development sentinel (`install_ad_stand_in 0.0.0-dev pass`), then the release |
| 23c | the stand-in reporting `dev` (`install_ad_stand_in dev pass`), then the release |

- 23a, the release-candidate form launches. With the server stopped and P's
  row finished (from 8e), the stand-in reporting the next patch above the floor with an `-rc.1`
  tag goes behind the shim in `pass` mode, handing every call to the
  release, and a harness `version` call reads it. The server starts: the
  gate passes (the bot server's first probe; the server keeps running), at
  least one CSCB launch call (spawn or resume) follows, P reports in
  (`waiting`), and the start writes no `ad-below-phase1-floor` entry. The
  server is stopped.
- The check, before 23b. The script reads the package version of the
  agent-director client the installed package resolves (the field the
  client's `version()` reports) from that client's `package.json`, found as
  `docker/ad-client-check.sh` finds it, with no agent-director call. The
  printer's `meetsPhase1Floor` must print `true` for it: the client's package
  version meets the floor, so a CSCB that judged it would launch in 23b and
  23c, and their refusals show it judges the binary's version.
- 23b, `0.0.0-dev` is refused. With the stand-in reporting the client's
  development sentinel behind the shim, a live `start` fails: the CLI reports
  the daemon's non-zero exit and no daemon runs; exactly one
  `ad-below-phase1-floor` entry equals the startup form of the floor message
  for `0.0.0-dev` and the binary's path, with its one server-log line; no
  `ad-system-install-unreachable` entry is written. The start makes
  `version` calls only (at least one), no new tmux session and no new Slack
  stub record line.
- 23c, `dev` is refused. With the stand-in reporting `dev` (a plain
  `go build`'s version) behind the shim, a live `start` fails as in 23b,
  launching nothing, with exactly one new `ad-system-install-unreachable`
  entry naming the `unparseable-version` reason and the binary's path (the
  client's `Client.create()` refuses a version that does not parse
) and no new `ad-below-phase1-floor` entry.

8a, 23b and 23c share one refused-start check: the CLI's non-zero exit
report, no daemon running, only `version` calls through the shim since the
start (the shim log is read whole, since the refused daemon never wrote its
PID file), no new tmux session and no new stub record line.

The committed base holds the 0.22.0 runtime and separate 0.17.0 and 0.10.0
fixtures. The committed package pin and runtime both meet the 0.20.0 serving floor without an overlay. Future candidate runs may overlay the selected current runtime/client. Candidate package checks still enforce the native minimum, all three CSCB floors, content, hashes and runtime identity; only exact package-pin equality and version syntax are relaxed. Overlay results, even using a published dist, remain SELECTIVE/non-gate evidence; native collab1 Codex and final published gates keep their existing restrictions. Scenario
23a still uses the stand-in reporting `<next-patch-above-floor>-rc.1`, the form
8d's passing wrapper reports, to test prerelease comparison. That stand-in is
not the actual-old-runtime refusal proof.

`dev` is not a CSCB constant: the script quotes it, citing
and HO §7 scenario 23.

Matched values, each printed by `fixtures/fmk-texts.ts` from the installed
package, beside scenario 8's floor, client-minimum label and client-minimum message:

| Value | Printer entry | `src/` |
|---|---|---|
| The client's development sentinel | `CLIENT_DEV_SENTINEL_VERSION` | `src/ad-version-gate.ts` |
| The unreachable entry's class label | `AD_SYSTEM_INSTALL_UNREACHABLE` | `src/install-check-labels.ts` |
| The unparseable-version reason | `UNREACHABLE_REASON_UNPARSEABLE_VERSION` | `src/ad-version-gate.ts` |
| The check: whether the client's package version meets the floor | `meetsPhase1Floor <version>` | `src/ad-version-gate.ts` |
| The `0.0.0-dev` floor message, startup form | `buildBelowPhase1FloorMessage 0.0.0-dev <path> startup` | `src/ad-version-gate.ts` |

#### Scenario 24: test-26

Test 26 shows agent-director's timing values are logged and govern CSCB's
waits, and that a settings file agent-director refuses is one alert per
affected persona, with nothing destroyed or counted, cleared once the file
is fixed, and that CSCB's call timeout below agent-director's slowest verb
is warned about at start and never retried over a live row, while above it
agent-director's own launch-timeout answer arrives. It runs in fmk mode on the release, with the Slack stub recording
each `chat.postMessage` text whole. Before the first start it writes the
scenario HOME's agent-director settings file with `write_ad_settings`, a
`[tmux]` table holding the scenario inputs names. Scenario 24 is
one of the three scenarios that write `[tmux]`, with scenarios 10 and 20
.

Each key is checked to be one of the package's `AD_TMUX_KEYS`, and each
value of the first table (and the change leg's 60) to be at or above its
minimum, before it is written:

| `[tmux]` key | Written | Minimum it is checked against |
|---|---|---|
| `pending_grace_seconds` | 30 (60 in the change leg; 61 in the call-timeout legs) | `pendingGraceMinimumSeconds` at the default `create_timeout_ms` and `pipe_close_wait_ms`; in the call-timeout legs the value is `pendingGraceMinimumSeconds` at 40000 and the default `pipe_close_wait_ms` |
| `stopping_window_seconds` | 30 | `AD_SETTING_MINIMUMS stopping_window_seconds` |
| `starting_session_seconds` | 120 | `AD_SETTING_MINIMUMS starting_session_seconds` |
| `create_timeout_ms` | 40000, in the call-timeout legs only | none (its key is checked, and the grace period is raised with it) |

The other `[tmux]` values stay agent-director's defaults. At the first
table's values G is 30 s, B 120 s (the greater of the `dialog_ready_timeout_ms`
override and G + 60 s) and the alert threshold 180 s (printed,
not used: the alert timings are unit-tested).

CSCB's config sets `health_check_interval` 0 (no health tick launches
anyone), `resume_enabled` true (S's finished row comes back by a `resume`),
`exit_timeout` 5 and `agent_director_poll_interval_ms` 3600000 (the
permission poller's `list` calls stay out of the shim's log), all CSCB's
own, through its config. The refused-value legs also set
`session_restart_delay` 0, and the call-timeout legs
`agent_director_call_timeout_ms` (30000, then 61000).

The test-only overrides in every start's `config.json` (see Rules for every
fmk scenario) shorten the production timers the legs would wait out.
`ad_version_recheck_interval_ms` 20000 and `dialog_ready_timeout_ms` 120000
are set in every leg (B's floor, so the held leg's slow-pace window, (G + 5 s,
G + 65 s), ends before B).

The refused-stopping, refused-grace and both call-timeout legs add
`unavailable_retry_base_s` 5 and `unavailable_retry_ceiling_s` 60, set
together. The stopping leg keeps the production retry timer: S's first retry
must fall due after the 30 s stopping window, for exactly one "still
stopping" refusal. The latch re-check is not overridden.

Test 26 runs about 18 minutes: about 8 for the legs before the refused
values, about 2.5 for each refused-value leg and about 2 for each call-timeout
leg.

Each persona (`t26_<x>`, one channel each) has its stub mode selected for
its working directory with `stub_mode`:

| Persona | Working directory and stub mode | Added |
|---|---|---|
| S | `work/s`, `linger-on-exit` | in the config from the first start |
| P | `work/p`, `unrecognised-dialog`, switched to `at-once` before B so the relaunch after the abort reports in | across a plain stop and start |
| Q | `work/q_link`, a symlink to `work/q_held` (`unrecognised-dialog`), re-pointed to `work/q_ready` (`at-once`) | across a plain stop and start |
| R | `work/r`, `unrecognised-dialog`, answered by `stub_press_enter` | by a confirmed reload |
| C1 | `work/c1`, `at-once` | by a confirmed reload while the settings file is refused (refused-stopping) |
| C2 | `work/c2`, `at-once` | the same, in refused-grace |
| | `work/t1`, delayed-reporting launch fixture | AD pending/launch-window and normal retry assertions; no startup autoanswer. |
| | `work/t2`, `startup-trust` | the same, in call-timeout-61000 |

A persona added across a restart is a plain stop, the config written, the
state dir's `config.json.last-applied` removed, and a start: with no
last-applied record the start applies `config.json` as it stands, with no
preview to confirm (see "Reload" in the repository's `README.md`). R's reload is confirmed by
renaming `config.json.pending` to `config.json.apply`, as Test 8 does.

The harness steps, all from the scenario's own shell: `write_ad_settings`
(set-up, the change leg, the refused-value legs and the call-timeout legs),
`stub_mode`, `stub_release` (S's lingering stub), `stub_press_enter` (R's
dialog), `tmux_shim_mode` (`slow-create` with a 50 s delay in the
call-timeout legs, then `log` again), re-pointing Q's symlinked working
directory by one rename (Q's row records the real path, so its `cwd` no
longer matches), the plain stops and starts, the `last-applied` removal and
the reload's confirmation, and harness `get` calls that read a row's
`launch_started_at`, `ended_at` or state (about once a second, in
call-timeout-30000). Every start of the script logs exactly
one values line.

The legs run in order, each on the state the one before left:

- values. The first start, with S: exactly one values line, equal to the
  printer's `buildAdSettingsValuesLine` for the written path, the three
  written values and the six defaults (it carries the nine `[tmux]` values
  only).
- stopping (scenario 13's "still stopping"). With S up, its session's
  creation time is taken, then `stop --stop-bots` (CSCB's `pause` makes S's
  row `ended` while its stub lingers) and `start` at once. S's first
  `resume`, made less than `stopping_window_seconds` after the row's
  recorded `ended_at`, gets exactly one refusal line carrying
  `STILL_STOPPING_PHRASE`. S's next `resume` (CSCB's UNAVAILABLE retry) is
  made more than the window after `ended_at`, while the old worker still
  runs and its session is younger than `starting_session_seconds`: its
  refusal carries `STILL_STARTING_PHRASE` and never `STILL_STOPPING_PHRASE`.
  After `stub_release`, a later `resume` brings S up (`waiting`). There is
  no post to S's channel, every refusal line says no spawn-failure notice,
  and there is no `spawn-failed` entry, no latch and no counted launch
  failure. S comes back by `resume`: CSCB makes no reuse spawn of S in the
  leg, and each CSCB spawn of S in it (the collision ladder's plain spawn)
  has its `ErrInstanceIdCollision` line for S (it met S's row and launched
  nothing).
- held. P is launched by this server process. Assert authoritative `launch_started_at`, pending grace/bound and ordinary retry cadence; no startup autoanswer occurs.

The two refused-value legs hold the suite's only deliberately refused
values (the exception makes,
). agent-director answers every store-backed call with
`ErrConfigMalformed` while the file is refused, and answers `version`. One
function, `refused_values_check`, checks both legs:

- The read. Exactly one refused-read line, at the first refused read,
  carrying the printer's fixed parts (which name the file) with the refused
  key between them; none at the next read, and no values line while the
  file is refused, so the last accepted values stay in effect.
- The alert. One onset post to the added persona's channel: the printer's
  fixed parts, naming the config file, around agent-director's description.
  One raise line for that persona and none for another; no post to any
  other persona's channel.
- Nothing done while refused. No CSCB delete, kill, `kill-finished` or
  `resume`, no stuck-launch abort, no counted launch failure and no persona
  read as dead. The one launch call is the added persona's plain spawn at
  the reload; a persona already up gets none. Each of the added persona's
  timed retries makes one `status` call, refused and read as unknown, not
  dead, launches nothing, counts nothing, and is re-armed with the reason
  `liveness-unknown`. "makes no spawn" is followed here: the
  retries do not retry the launch.
- `version` does not clear. The bot-server probe inside the refusal (its
  `version` call is answered) is followed by no all-clear and no clear line.
  The version probes inside the refusal ran: the count of could-not-run
  lines (`AD_VERSION_RECHECK_COULD_NOT_RUN_LOG_PREFIX`) is unchanged across
  the refusal.
- After the fix. The persona reads `waiting`, and its channel gets exactly one all-clear
  post, the printer's text, made after the fix, with one clear line. The
  first bot-server probe after the fix logs no values line (the values are
  unchanged) and no refused-read line.

Each refused-value leg waits for the added persona's retry timer to stop
(its pending-only retry reads the row `waiting`: the printer's
`unavailableRetryStoppedLine` for that persona, `pending-only waiting`,
`UNAVAILABLE_RETRY_STOP_ROW_LIVE`, matched whole) before it ends, so no persona
up at the next leg has a timer: a pending-only retry landing inside the
next leg's refusal would start a new episode.

The call-timeout legs' need is 60.9 s: the launch ceiling at C = 40 s,
max(Q + C + 2A + 4W, 2Q + C + 3W) = 45.9 s at agent-director's default Q, A
and W, plus `AD_CALL_TIMEOUT_NEED_MARGIN_MS` (15 s, `src/ad-settings.ts`).
`resume`, a reuse and a plain spawn share that ceiling, so there is no
separate case for the plain spawn; their equality is unit-tested
(`tests/ad-settings.test.ts`) and only derived in the
script's header. The file holds no `[pause]` table, so `pause`'s ceiling
(9 s plus the default 30 s) is below the launch ceiling. The script takes
the need from the printer (`adCallTimeoutNeed`, whose verb must be `resume`,
the launch row's first verb) and checks before the legs that 30000 lies
below `create_timeout_ms` and at or below the need, that 61000 lies above
the need, that the delay is longer than `create_timeout_ms`, and that the
printer's warning names 30000 and the need and gives none for 61000. "The
same launch" of call-timeout-61000 is a second persona's fresh plain spawn,
under the same settings file, after a restart without teardown that picks
up 61000; is up by then.

A bot-server probe is a CSCB `version` call in the agent-director shim's
log whose parent is the bot server; the server reads the settings file
again after each timed probe (`installAdSettings`, `src/ad-settings.ts`),
so each change-leg wait is bounded by the re-check interval (20 s, by the
`ad_version_recheck_interval_ms` override) plus 10 s.
Every time comes from the script's own polling, a shim line's time field,
a `server.log` line's ISO prefix, a stub record's `ts`, or a row's
`launch_started_at` or `ended_at`.

Matched values, each printed by `fixtures/fmk-texts.ts` from the installed
package:

| Value | Printer entry | `src/` |
|---|---|---|
| The nine `[tmux]` keys | `AD_TMUX_KEYS` | `src/ad-settings.ts` |
| The written values' minimums | `AD_SETTING_MINIMUMS <key>`, `pendingGraceMinimumSeconds` | `src/ad-settings.ts` |
| The defaults the grace minimum is taken at | `DEFAULT_AD_SETTINGS tmux <key>` | `src/ad-settings.ts` |
| The settings file's path, table names and pause key (read by `write_ad_settings`) | `AD_SETTINGS_RELATIVE_PATH`, `AD_TMUX_TABLE`, `AD_PAUSE_TABLE`, `AD_PAUSE_TIMEOUT_KEY` | `src/ad-settings.ts` |
| The values line's prefix | `AD_SETTINGS_LOG_PREFIX` | `src/ad-settings.ts` |
| The values lines | `buildAdSettingsValuesLine <path> <key>=<value>...` | `src/ad-settings.ts` |
| G, the alert threshold, and B over the written table and the floor override | `adGraceMs`, `adAlertThresholdMs`, `adLaunchBoundMs <the table> dialog_ready_timeout_ms=<override>` | `src/ad-settings.ts` |
| B in whole minutes | `wholeMinutes <B>` | `src/ad-settings.ts` |
| The re-check interval in effect | `effectiveTestTimer ad_version_recheck_interval_ms <the overrides>` | `src/test-timer-overrides.ts` |
| The test-only override block, and the loud line a start with it must log once | `testTimerOverridesBlock <key>=<integer>...`, `buildTestTimerOverridesLine <key>=<integer>...` | `src/config.ts`, `src/test-timer-overrides.ts` |
| The "still stopping" and "still starting" phrases | `STILL_STOPPING_PHRASE`, `STILL_STARTING_PHRASE` | `src/ad-description-phrases.ts` |
| The relaunching post for P | `formatPersonaNotice <P> stuckLaunchRelaunchingText <P's key> <B>` | `src/persona-notifier.ts`, `src/pending-row.ts` |
| The spawn-failed class | `STARTUP_ERROR_SPAWN_FAILED` | `src/session-manager.ts` |
| The stuck-launch abort's start line's fixed parts | `stuckLaunchAbortStartedLine <marker> <marker> <launch-start marker>` | `src/pending-row.ts` |
| The dead reading's fixed parts | `reprobeDeadLine <marker>` | `src/restart.ts` |
| The `reload-applied` line's class (`[slack] <class>:`) | `RELOAD_APPLIED` | `src/reload-apply.ts` |
| Q's sequence start line's fixed parts | `liveRowSequenceStartLine <Q's ref> LIVE_ROW_SEQUENCE_ENTRY_KILL <Q's id> <marker> launch <marker>` | `src/live-row-sequence.ts` |
| The step-2 wait's armed and end lines | `liveRowSequenceWaitArmedLine <Q's ref> <L> <G>`, `liveRowSequenceWaitEndedLine <Q's ref>` | `src/live-row-sequence.ts` |
| A run left in neither list | `liveRowSequenceRunLine <Q's ref> <step> <run> LIVE_ROW_RUN_NOT_JUDGED` | `src/live-row-sequence.ts` |
| The config file as the onset names it | `AD_CONFIG_FILE_DISPLAY_NAME` | `src/ad-config-file.ts` |
| The refused-read line's fixed parts | `buildAdSettingsRefusedReadLine <file> <marker> accepted` | `src/ad-settings.ts` |
| The onset's fixed parts, as posted for C | `formatPersonaNotice <C> adConfigMalformedOnset <marker>` | `src/persona-notifier.ts`, `src/outage-state.ts` |
| The all-clear, as posted for C | `formatPersonaNotice <C> ALL_CLEAR_TEMPLATE ad-config-malformed` | `src/persona-notifier.ts`, `src/outage-state.ts` |
| The raise line's fixed parts and the clear line | `adConfigMalformedRaisedLine <C's key> <marker>`, `adConfigMalformedClearedLine <C's key>` | `src/outage-state.ts` |
| The retry timer's longest wait in effect | `effectiveTestTimer unavailable_retry_ceiling_s <the overrides>` | `src/test-timer-overrides.ts` |
| When the retry timer's retries fall due: the production timer's first (the stopping leg) and the overridden timer's second (the refused-value legs) | `unavailableRetryDueS 1`, `unavailableRetryDueS 2 unavailable_retry_base_s=<n> unavailable_retry_ceiling_s=<n>` | `src/unavailable-retry.ts`, `src/backoff.ts` |
| A stop's reasons: a pending-only retry read the row live; a retry found nothing left to recover | `UNAVAILABLE_RETRY_STOP_ROW_LIVE`, `UNAVAILABLE_RETRY_STOP_RECOVERED` | `src/unavailable-retry.ts` |
| The could-not-run line's prefix (none across a refusal) | `AD_VERSION_RECHECK_COULD_NOT_RUN_LOG_PREFIX` | `src/ad-version-gate.ts` |
| The re-armed reason of a retry read as unknown | `RESTART_OUTCOME_LIVENESS_UNKNOWN` | `src/restart.ts` |
| The retry timer's retry, re-armed and stop lines | `unavailableRetryRetryLine <C's key> <retry> full`, `unavailableRetryReArmedLine <C's key> <retry> full <marker> 0`, `unavailableRetryStoppedLine <C's key> pending-only waiting <UNAVAILABLE_RETRY_STOP_ROW_LIVE>`, `unavailableRetryStoppedLine < key> full none <UNAVAILABLE_RETRY_STOP_RECOVERED>` | `src/unavailable-retry.ts` |
| The call-timeout legs' grace period (61) | `pendingGraceMinimumSeconds 40000 <default pipe_close_wait_ms>` | `src/ad-settings.ts` |
| The need and the verb whose ceiling sets it | `adCallTimeoutNeed <the call-timeout table>` | `src/ad-settings.ts` |
| The startup warning for 30000, and none for 61000 | `buildAdCallTimeoutWarningLine <30000\|61000> <the call-timeout table>` | `src/ad-settings.ts` |
| The launch-timeout phrase answer carries | `LAUNCH_TIMEOUT_PHRASE` | `src/ad-description-phrases.ts` |

C is the persona a refused-value leg adds (C1 or C2), and T is or . A
marker the script passes in place of agent-director's description, the
reader's reason or a retry line's reason, or in place of a persona key, a
reference, a row state or an alert context (a short identifier) or a launch
start (an ISO time the lines render as given), splits a printed text into
the fixed parts around it.

Lines with no exported builder are matched by a fragment quoted from `src/`,
each with its source named beside it in the script: the refusal line and
its no-notice tail (`src/session-manager.ts` `logRefusal`), the latch line
(`src/conflict-latch.ts`), the stuck-launch line (`src/pending-row.ts`),
the relaunch-failed line and the liveness-unknown line (`src/restart.ts`),
the refused liveness read's line (`src/server.ts` `isSessionAlive`), the
collision ladder's `ErrInstanceIdCollision` line (`COLLISION_HEAD`,
`src/session-manager.ts` `spawnForPersona`), the start sweep's lines
(`src/session-manager.ts` `reconcileOrphans`) and the `ad-config-malformed`
class the all-clear lists (`src/outage-state.ts` does not export it; the
printer's `ALL_CLEAR_TEMPLATE` checks it is one of `OUTAGE_CLASS_ORDER`).
The get line's `spawn` (what that line calls a plain spawn,
`src/session-manager.ts` `spawnForPersona`) has no export and is quoted
too.

`lib/historical-ad.sh` shares the immutable assets between Test 20 and Test 40
(model lane 2a), preferring `/opt/cscb-kit/historical-ad/v0.18.8/` for all three
historical assets: `agent-director-linux-amd64`, `agent-director-admin-linux-amd64` and
`install.sh`, each checked against its immutable sha256 in the existing
`preAgentDeliveryRelease` record. See [the three pins and acquisition contract](../docs/testing-guide.md#busy-send-integration-and-candidate-ad);
missing/symlinked files or wrong hashes in an existing kit fail without curl.

If the versioned directory is absent, binaries use tagged release URLs and the
installer uses
`https://raw.githubusercontent.com/gabemahoney/agent-director/v${old_version}/skills/install-agent-director/install.sh`.
Both routes verify all hashes before chmod/install; no historical runtime result
is established by these host controls.

After historical installation and before the refused CSCB start, Test 20
baselines both `stub-claude-launches.jsonl` and `stub-claude-launch-args`, treating
absent files as zero; both counts must remain unchanged after refusal. The
installer's own `claude mcp get` probe and its existing records are allowed.
`round11-repairs.test.ts` exercises the extracted sequence with inert install/start
seams: absent or preexisting records pass, while a new launch or args-only record
during the refused start fails.

Test 40's `lib/joint-ad-rollback.sh` requires the server stopped, remaining
scenario-owned tmux callers closed and an affirmative AD list containing only
ended/missing rows before switching stacks. It retains the candidate AD directory
with its store and installs historical AD 0.18.8 into a separate fresh store;
the guarded historical CSCB start refuses a still-installed candidate binary
by checking the historical hash/version/commit.

After stopping the historical stack, restore and verify the retained candidate
AD with its own store before the current server restarts. Only shim audit logs
cross directory switches, preserving the complete main-log prefix and end-record
offsets; candidate database/config/install bytes stay with the candidate.
`historical-ad-rollback.test.ts` exercises the actual helpers with inert callers
and installer, including pre-mutation asset failures, stopped/live/pending caller
checks, forbidden historical starts, separate stores, restoration and log continuity.

Test 20’s historical release printer reads only five validated literal exports
from the shared versions-helper source, without executing/importing its client.
Its isolated `/tests` layout has no node_modules; missing, duplicate, nonliteral
or malformed metadata fails. Host `fmk-texts-entries.test.ts` controls exercise
that layout independently of native refusal proof.

### The value printer

Shared-state entries include `sharedChannelSaved`, `sharedChannelEffective`, `sharedThreadSince`, `sharedThreadCreated`, `sharedAttemptOrder`, `sharedQueueSnapshot`, `sharedQueueReceipts`, `sharedThreadJoins`, `sharedOwnPostRecords`, `sharedOwnPostState`, `sharedQueueJoinsSaved`, `sharedDedupePreserved`, `sharedPersonaFacts`, `sharedMembershipEvent`, `sharedRecordedButton`, `sharedPostMark`, `sharedSuccessfulPost`, `sharedMessagesWaitingPost`, `sharedObservedPostEvent`, `sharedDeliveryExpectation`, `sharedAssertAccounting`, `sharedExpectedParts`, `sharedAssertContent`, `sharedInjectedExpectedParts`, `sharedAssertInjectedContent`, `sharedCronIdentity`, `sharedRecoveryRequest`, `sharedRecoveryPending`, `sharedRecoveryConsumed`, `sharedConfigurationMatches`, `sharedConfigurationValue`, `sharedAuthorityPreserved`, `sharedThreadStamp`, `sharedApplicationPreserved` and `sharedReviewConsumed`. Their argument/evidence contracts are exercised by the Scenario helper wrappers above; direct calls use the explicit config/record/log/journal paths listed in fmk-texts.ts’s entry synopsis. Production constants and diagnostic builders, including membershipRetryDelay, hold bounds and Thread Memory/shared-state reports, are printed from the installed package; they supply expected text, never the observation that makes a scenario pass.


`tests/integration/fixtures/fmk-texts.ts` is the one value printer of the
fmk scenarios, of Test 29, which runs it in shared mode, of Tests 31 and
50 and 70, and of Test 4, which prints its persona key, prompt-file paths and Tag
Description with it; its header comment is its full statement. A scenario
script cannot import TypeScript and never retypes a notice text, class
label, version or settings value that `src/` exports, so it asks the
printer, which prints the installed package's own export: a constant as it
is, or a builder's output for the given arguments.

Test 18's delivery-refusal cycle reads `REFUSED_AGENT_DELIVERY_KEPT_CLAUSE`
from `reload-preview-clauses.ts`; the separate `REFUSED_AGENT_KEPT_CLAUSE`
continues to describe agent refusal, including Test 40's removal preview.
`fmk-texts-entries.test.ts` reads Test 18's actual cycle selector and runs its
registered printer entry against the production delivery-refusal preview;
the original agent-refusal selector fails this no-model control.

- Usage: `bun "${SCENARIO_FIXTURES}/fmk-texts.ts" <entry> [<arg>...]`, run in
  the scenario's own shell (the printer is not a CSCB process, so not through
  `cscb_run`) and captured with a command substitution, the scenario failing
  when the printer fails. It prints the value byte for byte, with no trailing
  newline added.
- It reads the package from `CSCB_PKG_DIR` (default
  `/test-repo/node_modules/claude-slack-channel-bots`), which `scenario.sh`
  exports as the installed package under test
  (`$SCENARIO_REPO/node_modules/claude-slack-channel-bots`), and an entry
  that needs it, the agent-director client that package resolves.
- Failures print one `FAIL: fmk-texts: <reason>` line on stderr: exit 64 for
  no entry, an unknown one or arguments the entry does not take; exit 1 for
  a missing or mistyped export or a builder that throws. Without the image
  marker it exits 2 (see Image marker); `tests/host-safety.test.ts`'s marker
  audit covers it.
- It makes no agent-director call, starts no process or server, opens no
  socket and reads no token. The one file it writes is the private copy of
  the shared record that an authority-reading entry reads and then removes.
- `sharedAuthorityPreserved <config-path> <before-record> <after-record>`
  production-parses both records and silently succeeds only when reviewed
  source bytes, applied configuration, retired/pending intent, persona identity,
  choices, leave/destination boundaries, membership identity/member/boundary
  and inventory identity/incarnation are preserved. New observation times,
  evidence and shared revision may differ. Mismatch gives a safe generic error.
  Test 29 uses this after restart discovery; its source audit rejects changed
  choices, persona/app identity, reviewed bytes and parse validity, leak-checking
  input, baseline and current authority bytes before corruption.
- Test 29's strict discovery adds `off` entries while preserving reviewed input
  bytes: U1 is discovered off, U0 is genuinely unlisted. Explicit open-mode
  choices survive strict reactivation. `check_phase_a_inventory` is a test-only
  check, not an operator API. Tests 29/31 use explicit Slack inventory and the
  image-guarded bounded readiness wait in `scenario.sh`. Shared real-persona
  fixtures supply explicit membership data; existing FIFO, session, AD,
  acceptance and receipt controls stay.
- Its entries sit in one named map (`ENTRIES`), each named after the `src/`
  export it prints; `ENTRIES` joins the shared table with the fixed-argument
  and one-function tables (`ARGS_ENTRIES`, `FN_ENTRIES`) some scenarios'
  entries were built in, and a name in two tables fails every run. A
  scenario that needs another value adds a named entry there; there is never
  a second printer. The floor/settings table below lists scenarios 8, 23 and 24's entries;
  the [printer entry definitions](integration/fixtures/fmk-texts.ts) give each
  entry's argument contract in its `synopsis` field.

Test 72's handoff entries read private scenario observations after independent
shell session/report-in, worker/MCP, call/trail and exit checks. Expected
verdicts come from those observations; the production result builder checks
the printed line afterwards. Accepted alone supplies no report-in proof.

| Entry | Installed exports used |
|---|---|
| `handoffScenarioEvidence` | `src/handoff-outcome.ts` prefixes, `handoffAcceptedLine`, `handoffFailedLine` and `parseHandoffOutcomeLine` correlate the actual request in both logs: the one server record the parser finds for the request must carry the clean log's kind and whole payload, and a refusal must name `ErrSessionInUse` with a non-empty rendered reason; `src/cli-teardown.ts`'s `handoffResultOf` checks CLI result text. Only validated request/kind/completed/log-count facts are printed. |
| `namedHandoffCommandBoundS` | `src/config.ts`'s `agentDirectorCallTimeoutMsOf`, `src/cli-teardown.ts` precheck/teardown/relaunch/final-get bound exports and `src/clean-restart-intent.ts`'s `NAMED_RESTART_WAIT_MS` derive the outer harness deadline; this adds no production wait. |
| `resumeFromSupported`, `RESUME_FROM_MIN_VERSION` | Existing feature qualification uses the floor from `src/covered-delivery.ts` and `meetsAdFeatureVersion` from `src/ad-version-gate.ts`; ordinary serving floors remain separate. |
| `AD_CALL_TRIES`, `AD_CALL_TRY_SPACING_MS` | `src/ad-call-tries.ts`'s try count and spacing bound the `ErrStoreBusy` retries Test 72's call-region check folds. |

Existing namedRestart request/answer/store predicates and the immutable runtime
record are reused. The image-marker-before-import and scratch-HOME guards
remain.

Raw AD rows, transcript references,
provider descriptions, CLI/log captures and printer errors stay in private
scenario scratch and are removed by cleanup. Public success/failure evidence
uses only validated metadata, never credentials, saved environment, holder
details or Conversation text; see [Test 72's retained evidence boundaries](../docs/testing-guide.md#busy-send-integration-and-candidate-ad).

| Entry | Prints | `src/` |
|---|---|---|
| `PHASE1_FLOOR_VERSION` | the Phase 1 floor | `src/ad-version-gate.ts` |
| `AD_BELOW_PHASE1_FLOOR` | the class label | `src/install-check-labels.ts` |
| `AD_SYSTEM_INSTALL_TOO_OLD` | the native client-minimum refusal class | `src/install-check-labels.ts` |
| `AD_CLIENT_MINIMUM` | the installed client's minimum | `src/install-check.ts` |
| `buildSystemInstallTooOldMessage <found-version> <binary-path> <startup\|runtime>` | the native minimum message, with the startup instruction block when applicable | `src/ad-version-gate.ts`, `src/install-skill-pointer.ts` |
| `buildBelowPhase1FloorMessage <found-version> <binary-path> <startup\|runtime>` | the floor message in the startup or runtime form | `src/ad-version-gate.ts` |
| `RUNTIME_RECHECK_PHRASE` | the runtime re-check phrase | `src/ad-version-gate.ts` |
| `AD_VERSION_RECHECK_INTERVAL_MS` | the re-check interval, in decimal | `src/ad-version-gate.ts` |
| `AD_VERSION_RECHECK_COULD_NOT_RUN_LOG_PREFIX` | the could-not-run line's prefix | `src/ad-version-gate.ts` |
| `INVALID_FLAGS_HOLD_ALERT_TEXT` | the Cannot launch alert's body | `src/invalid-flags-hold.ts` |
| `formatPersonaNotice <persona-name> <entry> [<arg>...]` | another entry's value as posted in that persona's notice | `src/persona-notifier.ts` |
| `DELIVERY_STUCK` | the Delivery-stuck diagnostic class | `src/persona-diagnostics.ts` |
| `deliveryStuckNoticeHead` | the notice title/head before its changing message count, derived from production renderings | `src/delivery-notices.ts` |
| `classifyAdError <err-name>` | CSCB's class for the installed client's error class `<err-name>`, built from an envelope | `src/ad-error-class.ts` |
| `DEFAULT_AD_SETTINGS <table> <key>` | agent-director's default for `[<table>] <key>`, in decimal; an unknown table or key exits 64 | `src/ad-settings.ts` |
| `CLIENT_DEV_SENTINEL_VERSION` | the client's development sentinel version | `src/ad-version-gate.ts` |
| `AD_SYSTEM_INSTALL_UNREACHABLE` | the class label | `src/install-check-labels.ts` |
| `UNREACHABLE_REASON_UNPARSEABLE_VERSION` | the `ErrSystemInstallUnreachable` reason of a version that does not parse | `src/ad-version-gate.ts` |
| `meetsPhase1Floor <version>` | whether `<version>` meets the Phase 1 floor: `true` or `false` | `src/ad-version-gate.ts` |
| `AD_SETTINGS_LOG_PREFIX` | the prefix of the settings reader's log lines | `src/ad-settings.ts` |
| `buildAdSettingsValuesLine <path> [<key>=<integer>...]` | the values line for the settings file `<path>`: the nine `[tmux]` values, `DEFAULT_AD_SETTINGS`' own but for each given `<key>` | `src/ad-settings.ts` |
| `AD_SETTINGS_RELATIVE_PATH` | the settings file's path relative to a HOME | `src/ad-settings.ts` |
| `AD_TMUX_TABLE` | the timing keys' table name | `src/ad-settings.ts` |
| `AD_PAUSE_TABLE` | `pause`'s table name | `src/ad-settings.ts` |
| `AD_PAUSE_TIMEOUT_KEY` | `pause`'s wait key | `src/ad-settings.ts` |
| `AD_TMUX_KEYS` | the nine `[tmux]` keys, in order, joined by single spaces | `src/ad-settings.ts` |
| `AD_SETTING_MINIMUMS <key> [<part>]` | agent-director's minimum for `[tmux] <key>`, in decimal; for a minimum with parts (`pending_grace_seconds`), the named `<part>` (`floor` or `addend`) | `src/ad-settings.ts` |
| `pendingGraceMinimumSeconds <create-timeout-ms> <pipe-close-wait-ms>` | the grace period's minimum, in decimal | `src/ad-settings.ts` |
| `adGraceMs [<key>=<integer>...]` | G, in decimal | `src/ad-settings.ts` |
| `adAlertThresholdMs [<key>=<integer>...]` | the alert threshold, in decimal | `src/ad-settings.ts` |
| `adLaunchBoundMs [<tmux-key>=<integer>\|dialog_ready_timeout_ms=<integer>...]` | B, in decimal, over the `[tmux]` values and, when given, the floor override `dialog_ready_timeout_ms` (otherwise the production floor) | `src/ad-settings.ts` |
| `testTimerOverridesBlock [<key>=<integer>...]` | the `test_timer_overrides` JSON object for the arguments, compact, keys in the package's order (`{}` for none); `<key>` is one of the package's `TEST_TIMER_OVERRIDE_KEYS`, each value a positive integer within its bound (`MAX_TEST_TIMER_OVERRIDE_MS` or `MAX_TEST_TIMER_OVERRIDE_S`); an unknown or repeated key, a value out of range, only one of the two retry keys or a retry ceiling below the base exits 64 | `src/config.ts` |
| `buildTestTimerOverridesLine [<key>=<integer>...]` | the loud line the server writes at start for that block; empty for no override | `src/test-timer-overrides.ts` |
| `effectiveTestTimer <key> [<key>=<integer>...]` | the timer `<key>` in effect for that block, in decimal: the override, else the production default | `src/test-timer-overrides.ts` |
| `unavailableRetryDueS <retry> [unavailable_retry_base_s=<integer> unavailable_retry_ceiling_s=<integer>]` | seconds after its arm at which the retry timer's retry `<retry>` (from 1) falls due, in decimal, over the production base and ceiling or, when given (both together), the overridden pair | `src/unavailable-retry.ts`, `src/backoff.ts` |
| `wholeMinutes <ms>` | `<ms>` in whole minutes, rounded down | `src/ad-settings.ts` |
| `STILL_STOPPING_PHRASE` | the phrase an `ErrTmuxUnresponsive` carries for a row that still appears to be stopping | `src/ad-description-phrases.ts` |
| `STILL_STARTING_PHRASE` | the phrase an `ErrTmuxUnresponsive` carries for a row that still appears to be starting | `src/ad-description-phrases.ts` |
| `stuckLaunchRelaunchingText <persona-key> <launch-bound-ms>` | the stuck-launch post's relaunching text for that persona key and B (posted as a persona notice: wrap it in `formatPersonaNotice`) | `src/pending-row.ts` |
| `STARTUP_ERROR_SPAWN_FAILED` | the startup-errors class a failed start-pass launch writes | `src/session-manager.ts` |
| `liveRowSequenceWaitArmedLine <persona-ref> <launch-start-ms> <grace-ms>` | the step-2 wait's armed line for that persona ref (`"<name>" (key=<key>)`), launch start in epoch milliseconds and G | `src/live-row-sequence.ts` |
| `liveRowSequenceWaitEndedLine <persona-ref>` | the step-2 wait's end line | `src/live-row-sequence.ts` |
| `liveRowSequenceRunLine <persona-ref> <step> <run-number> <placement-export>` | the sequence's line for one `find-missing` run at step 3 or 4, with the placement the package exports as `<placement-export>` (a `LIVE_ROW_RUN_…` name) | `src/live-row-sequence.ts` |
| `AD_CONFIG_FILE_DISPLAY_NAME` | the settings file as a notice names it (`~/…`) | `src/ad-config-file.ts` |
| `adConfigMalformedOnset <description>` | the `ad-config-malformed` onset for agent-director's `ErrConfigMalformed` answer with `<description>`, built as the installed client throws it (its `ErrUnknownErrorName`; a client with a class of that name fails); posted as a persona notice: wrap it in `formatPersonaNotice` | `src/outage-state.ts` |
| `adConfigMalformedRaisedLine <persona-key> <description>` | the server-log raise line for that answer, classified by `classifyAdError` | `src/outage-state.ts`, `src/ad-error-class.ts` |
| `adConfigMalformedClearedLine <persona-key>` | the server-log clear line | `src/outage-state.ts` |
| `ALL_CLEAR_TEMPLATE <outage-class>...` | the all-clear for a bad stretch of the given classes, each one of the package's `OUTAGE_CLASS_ORDER`, given once, none with a detail; posted as a persona notice: wrap it in `formatPersonaNotice` | `src/outage-state.ts` |
| `buildAdSettingsRefusedReadLine <path> <reason> <accepted\|none>` | the line of a run of refused reads of `<path>`, `accepted` when a read was accepted before it, `none` when not | `src/ad-settings.ts` |
| `UNAVAILABLE_RETRY_BASE_S` | the retry timer's first wait (its waits double from it), in seconds, in decimal | `src/unavailable-retry.ts` |
| `unavailableRetryRetryLine <persona-key> <retry> <full\|pending-only>` | the line at the start of retry `<retry>` of the persona's retry timer, in that mode | `src/unavailable-retry.ts` |
| `unavailableRetryReArmedLine <persona-key> <retry> <full\|pending-only> <reason> <wait-ms>` | the re-armed line of that retry, answered `<reason>`, the mode unchanged, the next retry in `<wait-ms>` | `src/unavailable-retry.ts` |
| `RESTART_OUTCOME_LIVENESS_UNKNOWN` | the restart work's outcome, and a retry's again-reason, when the persona's liveness reads unknown | `src/restart.ts` |
| `unavailableRetryStoppedLine <persona-key> <full\|pending-only> <row\|none> <reason>` | the line of a stop of the persona's retry timer, in that mode, naming the row read (`none`: no row) | `src/unavailable-retry.ts` |
| `UNAVAILABLE_RETRY_CEILING_S` | the retry timer's longest wait, in seconds, in decimal | `src/unavailable-retry.ts` |
| `buildAdCallTimeoutWarningLine <call-timeout-ms> [<key>=<integer>...]` | the startup call-timeout warning for that call timeout and the values in effect; the empty text when the builder gives no line | `src/ad-settings.ts` |
| `adCallTimeoutNeed [<key>=<integer>...]` | `<need-ms> <verb>`: the call timeout's need, in decimal, and the verb whose ceiling sets it | `src/ad-settings.ts` |
| `LAUNCH_TIMEOUT_PHRASE` | the phrase an `ErrTmuxUnresponsive` carries when it ends a launch call as a launch timeout | `src/ad-description-phrases.ts` |
| `AD_VERSION_RECHECK_STOP_EXIT_CODE` | the exit status of the runtime re-check's stop, in decimal | `src/ad-version-gate.ts` |
| `launchUnavailableGetLine <persona-ref> <what> <err-name> <read> <launch-start\|no> <outcome-export>` | the line of the one get after the `<what>` of `<persona-ref>` ended in a launch timeout of the form `<err-name>` (one of the package's `LAUNCH_TIMEOUT_FORM_…` values, named as `launchUnavailableFormText` names it), the get reading `<read>`; this launch's row has the launch start `<launch-start>`, the row's `launch_started_at` as agent-director wrote it, read with `parseLaunchStart` (`no`: not this launch's row); the outcome the package exports as `<outcome-export>` (a `LAUNCH_UNAVAILABLE_OUTCOME_…` name) | `src/session-manager.ts`, `src/ad-error-class.ts`, `src/pending-row.ts` |
| `UNAVAILABLE_RETRY_STOP_ROW_LIVE` | a stop's reason when a pending-only retry reads the row live | `src/unavailable-retry.ts` |
| `UNAVAILABLE_RETRY_STOP_RECOVERED` | a stop's reason when a retry finds nothing left to recover | `src/unavailable-retry.ts` |
| `stuckLaunchAbortStartedLine <persona-key> <persona-ref> <launch-start>` | the stuck-launch abort's start line, `<launch-start>` as a row's `launch_started_at` (the line renders it) | `src/pending-row.ts` |
| `reprobeDeadLine <persona-key>` | the line of a row the re-probe reads dead | `src/restart.ts` |
| `liveRowSequenceStartLine <persona-ref> <entry-step-export> <instance-id> <last-read> <launch\|no-launch> <alert-context>` | the live-row sequence's start line, entered at the step the package exports as `<entry-step-export>` (a `LIVE_ROW_SEQUENCE_ENTRY_…` name), ending in a launch or not | `src/live-row-sequence.ts` |
| `RELOAD_APPLIED` | the class label of an applied reload's line | `src/reload-apply.ts` |

`adGraceMs`, `adAlertThresholdMs`, `adLaunchBoundMs`, `adCallTimeoutNeed`
and `buildAdCallTimeoutWarningLine` take the values in effect built from
their `<key>=<integer>` arguments: the `[tmux]` values, `DEFAULT_AD_SETTINGS`'
own but for each given `<key>`, and `DEFAULT_AD_SETTINGS_IN_EFFECT`'s
`pauseTimeout`. In every `<key>=<integer>` argument `<key>` is one of the
package's `AD_TMUX_KEYS`; an unknown key, a key given twice or a value that
is not an integer exits 64.

Given a marker in place of `<description>` or `<reason>`,
`adConfigMalformedOnset`, `adConfigMalformedRaisedLine` and
`buildAdSettingsRefusedReadLine` print a text whose parts around the marker
are its fixed parts; `unavailableRetryReArmedLine` and
`unavailableRetryStoppedLine` print one whose part before the marker is the
line's fixed head. More generally, a builder entry given a marker argument
(a key, a reference, a state or a description the scenario chooses) prints
a line whose text around the marker is the line's fixed part; the scenario
splits it there.

### Harness-only steps

The harness plays a human's acts with the helpers below. Each step is test-only and runs only in fmk mode inside the
image. It is made from the scenario's own shell (a subshell of it, such as a
command substitution, counts as that shell), never by a CSCB process, and
acts only on the scenario's own tmux server and store. `scenario.sh`'s
header gives each helper's arguments and output.

Every helper runs `require_ci_image` and then `require_scenario_home`
first. The tmux steps and the seeders run the real tmux (never the tmux
shim) on the scenario's server, and refuse when `TMUX_TMPDIR` is not the
scenario's or `TMUX` is set. Each step reads its effect back (the session,
pane, option, server, row or log it changed) and fails, through `fail`,
when the effect is absent. None reads a pane's text. A `<session>` argument
is a session id (`$N`) or a session name matched exactly, never as a prefix
of another session's.

| Step | Helper |
|---|---|
| A leftover: a session labelled with an earlier launch of an instance id | `seed_leftover` |
| A session with no label | `seed_unlabelled` |
| A session with no label whose environment holds only `AGENT_DIRECTOR_INSTANCE_ID` | `seed_env_only` |
| Another row's session holding a persona's session name | `seed_borrowed_name` |
| Another agent-director store's session (its label ends with another 16-hex store id) | `seed_other_store` |
| A persona's own session relabelled, in `@ad_owner` and its worker pane's `@ad_pane`, with an earlier launch's token | `relabel_session` |
| A grouped viewer session on a persona's session | `attach_viewer` |
| Renaming a session | `rename_session` |
| `remain-on-exit` on for one session | `set_remain_on_exit` |
| Setting and unsetting a global `@ad_owner` value (conflicting labels) | `ad_owner_global_set`, `ad_owner_global_unset` |
| Sending Enter into a stub's pane held at a startup dialog | `stub_press_enter` (see The stub worker) |
| Typing a line, then Enter, into a stub's pane: a message, or the exit sentinel `STUB_EXIT_SENTINEL` (scenario 7; a harness addition) | `stub_type_line` (see The stub worker) |
| Ending a stub worker, as a human quits Claude Code | `stub_type_exit` (see The stub worker) |
| Respawning a worker's pane with another process | `respawn_worker_pane` |
| Restarting the scenario's tmux server | `restart_tmux_server` |
| Re-binding its socket path while the old server runs | `rebind_tmux_socket` |
| Restoring a re-bound socket path to the recorded server, scenario 26 (harness addition) | `restore_tmux_socket` |
| Scenario 10 part B's store statement | `ad_store_mark_finished` |
| Scenario 19's `pending` row beside a leftover | `ad_store_seed_pending` |
| Scenario 25's unusable recorded name | `ad_store_unusable_name` |
| Scenarios 20 and 26's `pending` row with no launch start | `ad_store_pending_no_launch` (see The stub worker) |
| The switch-over runbook's online backup of the store (scenario 1, step 8) | `ad_store_backup` (see the store helpers under Scenario helper) |
| A human ending a leftover or a hand-made session by its session id | `end_session` |
| A worker whose process ends with no SessionEnd, scenario 26 (harness addition) | `end_worker_without_session_end` |
| A stub worker's MCP session ended from the client's side, scenario 26 (harness addition) | `end_stub_mcp_session` |
| A human's finished-row kill, agent-director-admin's `kill-finished` (scenario 10) | `ad_kill_include_finished` |
| A human's agent-director-admin `delete` of the row with the unusable name (scenario 25) | `ad_delete_unusable_row` |
| The host's `find-missing` loop | `run_find_missing_loop` |
| Re-pointing a persona's symlinked `working_directory` or `claude_config_dir` (scenario 2) | `repoint_symlink` (see The human's filesystem steps) |
| Another tmux server on its own socket, for scenario 10 part A's `TMUX` run (harness addition) | `start_second_tmux_server` |

The step that set `base-index` is withdrawn: no agent-director verb depends
on pane indices, and no helper sets it.

The label builders the seeding steps use are helpers too: `ad_new_token`
(a fresh 16-hex launch token, other than the row's current one and any
given), `ad_other_store_id` (a 16-hex id other than the scenario store's),
`ad_owner_label` (`ad1 <token> <session id> <instance id> <store id>`, the
store id the scenario store's unless given) and `ad_pane_label`
(`<token> <pane id>`).

The seeding helpers (`seed_leftover`, `seed_unlabelled`, `seed_env_only`,
`seed_borrowed_name`, `seed_other_store`) each run `new-session -d` with the
given worker command, in `-c <dir>` (default `SCENARIO_ROOT`). They refuse a
name that is taken or holds `.`, `:` or a control character. Each prints
`<session id> <pane id>`, then the token and store id for a labelled
session, and sets `SEEDED_SESSION_ID`, `SEEDED_PANE_ID`, `SEEDED_TOKEN` and
`SEEDED_STORE_ID`, which a call inside `$( … )` does not keep.

#### Scenario 10's harness additions

Each is a harness addition.

- Scenario 10 writes its `[tmux]` table with `write_ad_settings` (see
  Harness agent-director calls and store helpers), each value at its
  minimum.
- `start_second_tmux_server [<session-name>]` starts another tmux server,
  with the real tmux from the scenario's own shell, on its own socket
  `$SCENARIO_ROOT/tmux-second/tmux-<uid>/default`, with one detached session
  (default `<SCENARIO_TAG>_second`). It names that socket with `-S` on every
  call, so the scenario's own server is never touched, and the trap stops it
  with every other tmux socket under `SCENARIO_ROOT`. It refuses as the tmux
  steps do, and once a second server was started, and fails unless the
  socket answers with the new server's PID. It sets `SECOND_TMUX_SOCKET` and
  `SECOND_TMUX` (`<socket>,<server pid>,<session number>`, the `TMUX` value
  that points at it) and prints `SECOND_TMUX`.
- A harness agent-director call under another tmux environment needs no
  helper: a bash prefix assignment on `ad_capture`
  (`TMUX_TMPDIR=<dir> ad_capture find-missing`,
  `TMUX="${SECOND_TMUX}" ad_capture find-missing`) holds for that one call
  only, is made from the scenario's own shell and reaches the binary behind
  the shim. The shim logs the call's arguments and parent, not its
  environment.

#### Scenario 26's harness additions

Each is a harness addition.

- `restore_tmux_socket <moved-socket>` undoes `rebind_tmux_socket`, from the
  scenario's own shell with the real tmux, refusing as the tmux steps do.
  `<moved-socket>` is the `<socket>.rebound-<n>` socket under
  `SCENARIO_ROOT/tmux` that `rebind_tmux_socket` moved the recorded server's
  socket to (`REBOUND_SOCKET`). It reads the recorded server there, with its
  sessions and panes, ends the other server at `<socket>` (`kill-server`,
  then waits until its process is gone), moves `<moved-socket>` back to
  `<socket>`, and fails unless `<socket>` then answers with the recorded
  server's PID and the same sessions, panes and pane processes, each pane
  process still running. Every tmux call names its socket with `-S`, and the
  server at `<socket>` is ended only when its PID is not the recorded
  server's, so the recorded server is never the one ended; the step fails if
  the recorded server is gone before the move. It prints the recorded
  server's PID and clears `REBOUND_SOCKET`.
- `end_worker_without_session_end <pane-id>` ends a worker's process with no
  SessionEnd, from the scenario's own shell with the real tmux, refusing as
  the tmux steps do. It reads the pane's main process (`#{pane_pid}`, the
  stub) and sends only that process SIGKILL, so it runs none of its own code
  again and fires no hook; nothing else is signalled. It fails unless
  `<pane-id>` (`%N`) is a live pane and its process is gone within 10 s
  (`SCENARIO_WORKER_END_S`). agent-director's row is not touched: it reads
  live until a `find-missing` marks it, and with `remain-on-exit` on the pane
  and its session remain. It prints `<pane id> <ended pid>`.
- `end_stub_mcp_session <pane-id>` ends a stub worker's MCP session from the
  client's side, from the scenario's own shell with the real tmux, refusing
  as the tmux steps do; it runs `require_ci_image`, then
  `require_scenario_home`, before anything else. It reads the pane's main
  process (`#{pane_pid}`) and refuses unless that process is the scenario's
  stub (`$SCENARIO_BIN/claude`); it then finds the stub's one child running
  the scenario's copy of the MCP session client
  (`$SCENARIO_BIN/stub-mcp-session.ts`) and sends exactly that child
  SIGTERM. The stub itself is never signalled. It fails unless `<pane-id>`
  (`%N`) is a live pane, the stub runs exactly one such client, the client
  is gone within 10 s (`SCENARIO_MCP_CLIENT_END_S`) and the stub still runs.
  The bot server sees the session close; agent-director's row is not
  touched. It prints `<pane id> <stub pid> <ended client pid>`.
- `SCENARIO_AD_OWNER_OPTION` and `SCENARIO_AD_PANE_OPTION` are the two tmux
  option names agent-director labels a session and its worker pane with,
  `@ad_owner` and `@ad_pane`, as the seeding helpers set them. `src/` names
  neither.

#### Seeding rules

Every seeding and relabelling helper follows the contract seeding rules
(agent-director's handoff rev 15 and rev 17):

- Every `@ad_owner` label the harness seeds or relabels ends with the
  scenario store's own store id, which `ad_store_id` reads from the store's
  `store_meta` table. The exception is `seed_other_store`, whose label ends
  with an `ad_other_store_id` id: agent-director reads a label with another
  id as another store's and never acts on it.
- Every leftover the harness seeds or relabels carries `@ad_pane` =
  `<the label's token> <the pane's id>` on its worker's pane, as a leftover
  agent-director made does. agent-director finds a leftover's pane only
  through that label; without it `read-pane` answers "the agent's pane was
  not found".
- A session seeded by hand for agent-director to adopt after a lost create
  reply would carry `@ad_pane` = `<the row's launch token> <the pane's id>`.
  No scenario seeds one, so no helper makes one.
- A lost-create-reply scenario uses AD pending/launch-window evidence and normal retries. Any explicit fixture dialog is answered by the test operator.

#### Store statements

Each statement is one `ad_store_edit` UPDATE that names the row by its
instance id and by its `row_version` as read just before, so an
agent-director write in between leaves the row unwritten and the step
failing. The row is read before and after, and the step fails unless the
columns below hold their new values and every other column keeps its old
one.

| Helper | Scenario | Columns it changes |
|---|---|---|
| `ad_store_mark_finished <id> <missing\|ended>` | 10 part B; 8, in test-20's 8d and 8e | `state` to `missing` or `ended`; `ended_at` to now minus the stopping window, in whole seconds, in the store's `YYYY-MM-DD HH:MM:SS` UTC layout; `launch_started_at` NULL; `row_version` + 1. Prints the `ended_at` written |
| `ad_store_seed_pending <id> [<leftover-token>]` | 19 | the existing row made `pending`, as a spawn whose process stopped before its create leaves it: `state` `pending`; `launch_started_at` now, in milliseconds; `launch_token` a fresh token other than the row's current one and the leftover's; `ended_at`, `pid`, `proc_starttime`, `tmux_server_pid`, `tmux_server_started`, `tmux_server_starttime`, `pane_id`, `pane_pid` and `pane_starttime` NULL; `row_version` + 1. A harness `status` read must then read `pending` with a launch start. Prints the token |
| `ad_store_unusable_name <id> <name>` | 25 | only `tmux_session_name`, to a `<name>` holding a `.` and only letters, digits and `._-`, on an `ended` or `missing` row; `row_version` kept |
| `ad_store_no_agent_pane <step> <id>` | 9 and 20, AD ≥ 0.18.0 | `pane_id` set to a verified nonexistent pane, `row_version` + 1; the worker and its process identity stay alive, so active reads keep the row live while read-pane reports the missing pane |
| `ad_store_pending_no_launch <id>` | 20 and 26 | `state` `pending`; `launch_started_at`, `launch_token`, `pid`, `proc_starttime`, `pane_id`, `pane_pid` and `pane_starttime` NULL; `row_version` + 1. It reads the row first and guards the UPDATE on the `row_version` it read, failing when the UPDATE changes no row (agent-director wrote the row in between); it then reads the row again and fails unless only these columns changed, each as named. Before 0.18.0 a harness `status` read must then read `pending` with no launch start; from 0.18.0 the row is past its grace, so the next read of it (CSCB's or the harness's) marks it missing, and there is no such read |

`ad_store_mark_finished` reads the stopping window from `[tmux]
stopping_window_seconds` in `$HOME/.config/agent-director/config.toml`, or uses
agent-director's default, 90 s, without one. It refuses while the worker's
session is younger than that window: the `ended_at` it writes must be later
than the session's creation.

#### The human's agent-director actions

- `end_session <session id>` ends a leftover or a hand-made session with
  `kill-session` and fails unless it is gone.
- `ad_kill_include_finished <id>` is the human's finished-row kill,
  agent-director-admin's `kill-finished` (agent-director's own `kill` takes
  no `--include-finished`), made through `ad_admin_capture` as a direct child of the shell that calls it,
  so `assert_no_cscb_include_finished` accepts it.
  It sets `AD_KILL_OUT`, `AD_KILL_ERR` and `AD_KILL_RC`, prints the output,
  and fails on a non-zero exit, on a result without `kill_sent`, or when the
  shim's log holds no new line for the call. agent-director-admin refuses this
  kill on a live row, so the row must read `ended` or `missing` first (as
  `ad_store_mark_finished` leaves it). It also refuses until the session is
  at least the starting-session bound old: `[tmux]
  starting_session_seconds`, 300 s by default and 60 s at its minimum. A
  scenario that uses it sets a smaller bound in its `[tmux]` table
  (scenario 10) or waits 300 s.
- `ad_delete_unusable_row <id>` is scenario 25's step, a human removing the
  row whose recorded name `ad_store_unusable_name` made unusable. It refuses
  unless that name holds a `.`. It reads AD's reported `busy_send` coverage;
  only a covered, still-running worker gets a negative delete control,
  requiring `ErrSpawnNotDeletable` and an unchanged row. Uncovered rows and
  the base release skip that control because their delete is unconditional.
  It finds exactly one session on the scenario server by the row's pane id,
  PID and live start identity, reading each session's owner option directly.
  Tmux format records use spaces, with the free-text pane label last, so control-character sanitizing cannot change the delimiter.
  Foreign instance/store or pane labels refuse; absent labels and token
  differences print expected/actual labels. A live worker with no unique
  matching session fails immediately with all pane/owner metadata. It
  rechecks the identity, ends that session by `$N` (and a surviving pane
  with the same process identity by `%N`), and waits up to
  `SCENARIO_WORKER_END_S` for agent and registered issuer identities to exit.
  Both stop checks establish pane existence with `list-panes -a`: tmux 3.2a
  can return success with empty fields for `display-message`/`show-options`
  on gone targets. An absent pane or stopped server needs no stop; other
  listing errors fail, and a surviving shared pane still needs the captured
  PID/start and label checks. A worker that ended before the stop is logged
  as already gone and still goes through the process exit barrier.
  Exit judgement follows AD: starts are opaque identities, and zombies/dead
  tasks count as exited. Unknown process identity or namespace is not exit
  proof. A timeout names every blocking source, PID, recorded/observed start,
  state, comm, PPID/PGID/SID and namespace match, plus whether the labelled
  session was found and ended; it reads no cmdline or environment. A covered scope
  is refreshed from the read-only store on every poll, including prior
  published Launches; no AD input or layout records are changed.
  Only then must agent-director-admin's `delete` (through `ad_admin_capture`)
  exit 0 reporting the id `ok` and the row be gone. This also works when
  the worker already exited, as in Test 27. It is the only audited
  agent-director `delete` site under
  `tests/integration`: no fixture calls `delete`, and
  `tests/host-safety.test.ts` audits that statically over every shell and
  TypeScript file there. It runs from the scenario's own shell, as
  `assert_no_cscb_delete` requires.

Test 0's stop-line self-check expects two stop lines before AD 0.18.0 and
one from 0.18.0: the no-launch-start stub stops silently after its status
marks the row missing, leaving only the status-failure leg's stop line.

For that modern no-launch leg only, the reporting stub receives a copy of its
registered hook settings with the first SessionStart command routed through
the scenario's existing AD shim. Other fields and hook arguments are unchanged,
and the held worker keeps its original settings. The log check accepts only
the scenario shell or that exact reporting stub's status/hook argv, while
CSCB call counts remain zero.

The leg first observes missing passively, then requires get's confirmed tmux
state, explicit null reason and `confirmed_at` between the edit and passive
observation's return. Every possible marking call must be that stub's status;
the verifier is excluded by a pre-get physical cut.

A retained tick keeps its checks and attribution; an absent tick requires the
same seeded episode, completed CLI producers and a final empty snapshot after
the existing quiet interval. Hooks at or after the confirmation fail, and a
present tick retains its separate hook cutoff. Stop-line, hook-count and
live-stub checks still apply.

#### The find-missing loop

`run_find_missing_loop [<interval-s>]` plays the host's `find-missing` loop,
for a latched persona's row only: outside the permission observer's original
`check_permission` discovery and tracked-request reconciliation, CSCB makes no
extra call for a latched persona beyond its scheduled recheck. In these scenarios
there is no permission prompt, so the loop marks its row
`missing` or clears a `provenance_conflict` note on AD before 0.18.0.
From AD 0.18.0 a recheck's active read can also mark the row or clear its
note; test 23 keeps the note's cause until the clearing event and attributes
R1/R2's marks to either CSCB or the loop. An unlatched persona's row is marked by CSCB's
own pending-row runs, and the harness runs no loop for it.

Decision D2: the loop also plays the
host's `find-missing` cron for scenario 26's unlatched rows, in
`test-28-fmk-provenance.sh`'s restarted-tmux-server and `remain-on-exit`
legs, because names `find-missing`, not CSCB, as what marks those
rows `missing`. Each of those legs starts the loop after its harness step,
waits until the row is marked, then stops it. The `pending`-row leg's use is
the latched one above before AD 0.18.0; from 0.18.0 CSCB's first read marks
it missing and that leg starts no loop.

Leg 8 (forced reuse spawn) also starts the loop, after the teardown, for A's
row before `fmk-driver.ts` reuses it, waits until it is marked and stops it.
It needs the loop because after `stop --stop-bots` no CSCB process runs,
`kill` writes no row state and the stub ignores the pause's `/exit`, so the
row would stay `waiting`.

- The interval defaults to `SCENARIO_FIND_MISSING_INTERVAL_S`, 30 s in
  `/ci`; the host's loop runs every 300 s.
- The loop is a background subshell of the scenario's shell, registered
  with `track_pid`. It runs `find-missing` with no arguments through `ad`,
  then sleeps the interval, until it is stopped or the trap ends it. It
  refuses to start while a loop runs.
- Each run writes `run.<n>.out` and `run.<n>.err` and one line,
  `run <n> TAB start <time> TAB end <time> TAB exit <status>`, followed by
  its output indented (`  out| `, `  err| `), to `FIND_MISSING_LOOP_LOG`
  (`$SCENARIO_ROOT/find-missing-loop/loop.log`). It sets
  `FIND_MISSING_LOOP_PID` and `FIND_MISSING_LOOP_INTERVAL_S`.
- Its calls' parent is the loop subshell, whose command line is the
  script's own, so `cscb_ad_calls` and `cscb_ad_count` count none of them.
- `stop_find_missing_loop [<timeout-s>]` stops it with SIGTERM (default
  30 s). A run in flight finishes and writes its `run <n>` line, then the
  loop leaves, so no run's line is lost and a later loop numbers its runs
  after it. `find_missing_loop_runs` prints how many runs the
  log holds, and `wait_find_missing_runs <n> [<timeout-s>]` waits for `<n>`
  more (default `<n>` intervals plus 60 s), failing early when the loop
  stops.

#### The human's filesystem steps

`repoint_symlink <link> <target>` is a harness addition. It plays a human re-pointing a persona's symlinked
`working_directory` or `claude_config_dir` while the persona's row stays in
the store. agent-director's `spawn` records the real `cwd`, CSCB writes the
`config_dir` label by real path, and `compareRowToPersona` resolves the
persona's directories by real path at every comparison. So after the
re-point the persona compares unequal to the row its last launch recorded:
a real `cwd` or `config_dir` mismatch, with no config edit.

- `<link>` must be an existing symlink and `<target>` an existing
  directory, both under `SCENARIO_ROOT` as written and by real path
  (`<link>`'s directory by real path, the link itself not followed). It
  refuses anything else, leaving the link as it was.
- It makes a new link to `<target>`'s real path beside `<link>` and renames
  it over `<link>`, so a reader never finds the link missing, then fails
  unless `<link>` resolves to `<target>`'s real path.
- It makes no tmux or agent-director call. Like every helper here it runs
  `require_ci_image` and then `require_scenario_home` first, and only in fmk
  mode; `tests/host-safety.test.ts` audits that the home check comes before
  its first move.

#### The 0.10.0 seeders

A script that sets `SCENARIO_AD_START=0.10.0` before sourcing starts on
agent-director 0.10.0 (`install_ad_010`) with no store; 0.10.0's first
`spawn` creates it. The seeders make 0.10.0-era rows in that store, before
the release's install (`install_ad_release`) migrates it. Both refuse
unless the binary behind the shim reports 0.10.0, no `install_ad_release` has run
in the shell, and the store, if any, has no `store_meta` table.

- `seed_010_row <id> <session-name> <dir> [<key>=<value>...]` makes one row
  with 0.10.0's own `spawn`, through `ad_capture` from the scenario's shell,
  with a `--label` per `<key>=<value>`. Its worker is the stub in the mode
  selected for `<dir>`, `at-once` unless the caller chose another with
  `stub_mode` first; 0.10.0's hooks are shell form, and the stub fires them
  from their words. In `at-once` it waits (`SCENARIO_SEED_REPORT_S`, 60 s)
  until the row reports in to a live state. Prints `<id> <session-name>
  <session id> <pane id>`.
- `seed_prepersona_fleet <config.json> <channel-id>=<slack-name>...` makes
  one `seed_010_row` per channel the pre-persona config's `routes` names, in
  its order, in that route's `cwd` (`~` expanded; it must be absolute). It
  names and labels each row as the published pre-persona package (0.10.0)
  does: instance id `cscb_<name>_<channel id>`, session
  `slack_bot_<name>_<channel id>`, labels `service=cscb` and
  `channel=<channel id>`, and no `persona` label. `<name>` is the channel's
  Slack name normalized as that package does: lowercased, each run of
  characters other than `a-z` and `0-9` turned into one `_`, leading and
  trailing `_` dropped; a name that normalizes to nothing gives
  `cscb_<channel id>` and `slack_bot_<channel id>`. The package reads the
  name from Slack, never from `config.json`, so the caller passes one per
  routed channel (ASCII only). Every route is checked before the first row
  is made. Prints one line per row, `<channel id> <instance id> <session
  name> <session id> <pane id>`.

Before `install_ad_release`, end every seeded worker using the old CLI and
reconcile the rows to `ended` or `missing`. After installation the terminal
rows are kept, with no `launch_started_at`; their workers and sessions are
absent, and the seeders refuse. Rebuild live fixtures only after the upgrade.

### The stub worker

Before a harness resumes an ended AD row, wait with a bounded deadline until
the old tmux session ID is gone and its pane pid is dead (a zombie counts as dead).
Use the row's recorded session name and socket to capture the live pane pid
and tmux's unique `#{session_id}` (`$N`) together before ending it as a positive
control.

Poll `list-sessions -F '#{session_id}'` on that socket for the exact ID,
so a replacement using the same name does not hold the old life's barrier.
AD can refuse an earlier resume as "still stopping" even though the row already
reads `ended`.

An exit-1 query reads as "gone" only for the three tmux 3.2a client outcomes of
a gone server: `no server running on <socket>` (the exited server leaves its
socket file, so this is the usual one), `error connecting to <socket> (No such
file or directory)`, and `server exited unexpectedly` (a query that reached the
server while it exited). Anything else fails closed, a status 0 with stderr
included. Every failure of `fixtures/ended-life.ts`'s barrier names its cause
(query, status and a fixed stderr label, timeout, or what still held at the
deadline), never just "old life never exited"; test 24's shell barrier labels
its query failures, but its deadline message stays generic.

Test 4 uses `slow-exit` to keep each old worker alive for 3 s after SessionEnd.
It requires an observation of the old session at `ended` in both resume phases,
then one strict resume preserving the original session ID and `--resume` args.
`fixtures/ended-life.ts` shares that barrier with the shared notice fixture;
the notice evidence journal retains the pre-sentinel live identity for resume.

`tests/integration/fixtures/stub-claude.sh` runs only in the scenario's isolated environment. Its mode controls test input and hook timing, never CSCB readiness. AD row state and typed outcomes control CSCB progression. Test operators may answer explicit fixture dialogs; CSCB sends no startup answer.

Test 0's `stub_tty_pause` leg runs the worker in a real tmux pane and checks
both pause sequences: C-u, `/exit`, CR (AD 0.20) and C-c, `/exit`, CSI-u Enter
(AD 0.21). Each must survive the clear, fire SessionEnd exactly once from the
worker PID and exit 0. The FIFO composer check also requires both clears to
discard drafts, exact multiline receipts for CR and CSI-u Enter, and one
consumed record per byte. These checks do not depend on the image's AD version.

All four timed reads converge on one post-read handler: a stored key on success
or timeout reaches the existing composer and consumption record once, an empty
timeout returns to timing logic, and EOF ends the worker. The deterministic
`round11-repairs.test.ts` control drives the actual handler/composer through
stored-key statuses 129/142/255, empty timeout, normal input, Enter and EOF,
requiring exact `submitted:abcd` output and five consumption records. Its
four-branch source guard rejects a timeout discard inserted at any read site;
these unit controls for Bug `b.tkg` perform no real timed read or native-input
qualification and change no timer, retry or sleep contract.

FileChanged in the launch settings enables the covered idle-wake fixture for both send modes:
watch-only absolute matcher entries register wake paths and baseline mtimes at
process setup, before SessionStart. SessionStart (including refires) also
supplies wake paths through `hookSpecificOutput.watchPaths`; new paths merge
without resetting an existing watch's baseline. Mtime changes run the
registered FileChanged asynchronously as a direct child. A single touch
between setup and the first poll remains observable. The main loop reaps
its status and fully drained stderr, then splits exit-2 output into exact AD
Messages. This mirrors asyncRewake so busy wake hooks cannot stall displayed
controls. Groups remain sequential; mtime changes in flight refire after reap.
Exit never waits for in-flight hooks or takes in their later output; their own
budgets and container cleanup bound the remaining work and scratch files.
The shared take-in writes each hash/receipt once; UserPromptSubmit
sees AD 4f2b16da's escaped wrapper and Stop ends an ordinary turn. Covered
ordinary workers record `ordinary-receipt` after a successful transcript write
and `ordinary-stop` after Stop; neither is an input control. When FIFO completion
requires Stop, it binds that Stop to the same wake ID; ID-less ordinary evidence uses physical callback boundaries
when uniquely known, otherwise only an own-hash Stop counts, and ID-less evidence
cannot borrow an ID-bearing Stop. Displayed states retain per-Message receipt
controls and a shared final Stop; explicit `stop` fails closed while a covered
batch member remains held. Missing UPS/Stop fails
closed. Without FileChanged the legacy typed-input path and hook I/O remain.
PostToolBatch steer and the real Claude composer are outside this fixture.

Test 73 records each opted-in watch in `stub-claude-watches.jsonl`, with route
`settings-matcher` or `session-start`, and checks the route against that
launch's recorded settings. Its legacy route retains registration 0–500 ms
after SessionStart hook exit, sampling the baseline after that delay and
requiring delivery before diagnostic force through AD's startup retry. Its
matcher route baselines at setup and delays only the first poll by the same
sweep, preserving a single startup touch without a retry. Both routes retain
all custody, launch identity, receipt, observation and diagnostic-force checks.

The route-aware observers read `busy_send` from the actual AD row. Covered
completion needs a prior submitted request matching the delivered UUID and
part, plus the stub's same-session take-in hash; a delivered fact alone never
proves worker receipt. The fixture CLI `stub-submission-audit.ts worker-route key`
prints `covered` or `legacy` from that actual row. Test 50 verifies each exact
transcript receipt and tracks Message receipts separately from wake Stops,
retaining Typed's submitted-count/one-in-flight checks. Test 29's drain uses the same shared receipt view as
Tests 46/47/65/66/67. No scenario pins its launch to the legacy route.

Covered control history and its consumed cursor belong to the conversation
across manual and ordinary (`at-once`) resumes. Partial history never justifies
a consumed cursor: if either history file exists, both must be regular, with a
valid cursor bounded by the newline-complete consumed prefix. `fmk-source-audit.test.ts` exercises both
resume modes, 1/94 consumed receipt commands and one subsequent control consumed
once; invalid/missing/incomplete history is refused without altering its bytes.

Covered `fifo` and `held` check take-in, worker submission, receipt, durable delivery and completion in submitted Pair order, allowing a multi-Message wake's shared Stop. In `held`, an exact pair's affirmative durable AD Held Result (`get-delivery`) or same-session worker take-in/submission proves its acceptance; successors cannot complete before the head. Unknown/missing Results without worker proof, foreign or reused pairs, duplicates and unexpected refused/sent/submission-blocked records fail. Snapshot evidence retains physical record order across compaction. Each manual Message needs its own receipt control; the final control may supply the shared Stop. Historical Proven/Uncertain barriers belong to the [engine suites](../docs/testing-guide.md#delivery-engine-and-model-fixtures); Typed/legacy one-in-flight checks remain.

Test 50's `held-items <holder-seq> <target-seq>...` assertion permits covered intents while the manual holder's turn stays open, but rejects target worker input, receipts, delivery, refusal or blocking. `undispatched` and `pending` still reject any submitted intent, worker input or delivery.

Test 46 and the shared recovery helper mark manual workers before crash, then observe reconnect after the held wake's final Stop. The shared receipt wrapper completes the wake sequentially before reconnect/drain.

In Test 46 phase 1, `reconnect_after_receipt` defers reconnect for a covered partial head release. If AD instead hands the pre-crash Held tail to the old worker as a separate wake at the head's Stop, registered take-in evidence selects its release on the old worker before `reconnect-wait`; otherwise reconnect precedes the tail receipt. A following item must reach the replacement worker.

The final reconnect barrier requires a replacement live worker and a new own MCP connection with unchanged identity/cwd. `shared-stub-lifecycle.ts` observes evidence without sending controls or resuming.

Queue submission timestamps reject new submissions after restart before that persona's MCP reconnects (SR-15.2(f)); a pre-crash Held take-in is distinct from a new submission. The observer reads submissions before the connection-log cutoff, so a legal post-connect submission cannot be paired with an older log snapshot. An observed pre-connect submission fails immediately.

The fixture's generic prerequisite/binding failure line is accompanied by masked metadata: every `requireFact` failure names its `check`, and `reconnect-timeout` names its fixed `cause` and numeric worker/connection/control facts. `shared-stub-permission.test.ts` checks these through the actual outer catch, including redaction of private facts.

`deferred-by-old-worker-wake` requires the predecessor still to be the live worker with a later wake not yet ended by Stop; otherwise the cause names the current worker/connection/control blocker.

The helper instruments only its own AD client by import and retains whitelisted lifecycle JSONL beside the mark and in the script log, which collectors keep in test-results. The server receives no test injection.

Existing server reconnect failure logs contribute only time and outcome class; successful server pause/resume calls have no per-verb log. Helper reads retain state, session, AD process liveness, lifecycle times, prior-session count and failure-reason presence, plus worker PID/launch, cursor/control counts, MCP connections and hook hashes/times.

Covered stubs append one bounded exit record containing only a fixed cause, PID, session hash and time; legacy stubs write none. The collector joins the predecessor PID/session/time window with helper AD-verb observations and server failure classes, keeping one current `.summary.json` beside each mark and printing it into the retained script log, including on barrier failure and collect-on-exit. An unattributed exit yields `stub-exit-unattributed` (plus any observed replacement); a named self-exit yields `stub-self-exit:<reason>`; a replacement without an exit record yields `replacement-live`.

The EXIT-only journal leaves signal dispositions unchanged. An `exit-unattributed` cause means a fatal signal or an uncaught failure; the stub does not name signals, and SIGKILL leaves no record.

Keep the EXIT path free of Bash reads and command substitutions: Bash 5.1 can longjmp out of it through a stale `read -t` alarm. An external Python process checks the open journal's size and appends the fixed record within the 64 KiB cap under `flock -w 0.2`. Without an R15 request marker, covered stubs make this single bounded lock attempt; lock or journal failures stay silent.

R15's pty driver (`tests/fixtures/stub-signal-exit.py`) creates a PID-keyed `stub-claude-exit-barrier.<pid>` request marker before signalling the covered stub. In EXIT, the stub first attempts `flock -E 75 -w 0.2` while the driver holds the journal lock; only the contention timeout publishes `.ready` containing `ready\n`, after the `read -t 0.1` alarm has expired. The driver observes that record, unlocks, then writes `.released`; only after observing `.released` does the stub attempt the bounded append.

The driver prints `lock_held` and asserts it is at least 0.1 s, preserving the alarm-in-EXIT precondition. The covered SIGTERM late-unlock row deliberately adds 0.25 s after `.ready` and before unlock, requiring the same single `exit-unattributed` row and original signal status within one second. The external Python acknowledgement waiter's 2 s cap is solely orphan cleanup beyond that one-second test bound.

The `covered-no-request` SIGTERM control creates no request marker and holds the journal lock until it observes worker exit within the same one-second bound, then unlocks. It asserts a hold longer than 0.2 s, no journal row, no handshake markers and empty stderr, exercising the ordinary silent contention failure.

With neither an exit record, replacement nor an AD pause/resume observation, the class is exactly `no durable pause/resume evidence in window`. This cannot distinguish no invocation from a silent precondition-refused pause, identify a signal or its sender, or establish that AD judged liveness incorrectly.

No AD store file is read. Diagnostics never satisfy a failed barrier or receipt; the strict binding, AD install and scenario re-shim remain unchanged.

If test-66’s phase-12 “restarted worker did not reconnect” wait fails, a best-effort capture runs before cleanup and names `test-66-shared-channel-recovery-own-post.sh.diag-<n>.txt` beside its log in `test-results/`. Within four seconds and 2 MiB it retains topmost matching persona work-directory process identities and descendants under the scenario tmux server identified by a valid PID/start record, or, only in the CI image when no record exists, one distinct server PID queried on the inherited default socket (`identity=harness-record` or `identity=ci-default-socket`), signal masks/pending signals and wait channels, scenario tmux session names/pane PIDs and matching root pane marks, the optional stub exit journal, the last 80 lines of persona/shared MCP logs, and server.log (oldest lines dropped when needed, with a notice); token/URL text is redacted, and no argv, environment, descriptor targets, terminal output or AD store is read.

Test 29 arms the same pre-cleanup collector only during `permission_phase`, including the `complete-N` observation. Failure retains `test-29-invited-channels.sh.diag-<n>.txt` under the same CI gate, four-second deadline, redaction and 2 MiB cap. In addition to process descendants, signal masks, wait channels and the covered EXIT journal, it keeps per-session control counts versus persisted cursors, registered hook PIDs/events and permission hook outcomes (bounded regular-file reads; at most 32 sessions). A passing phase disarms capture; missing diagnostics never change the verdict.

| Regression | Coverage |
|---|---|
| `fmk-source-audit.test.ts` | Fake-hook covered loop with ordered ordinary Message hashes and a sole-sentinel take-in record before UPS, no ordinary receipt/Stop for that sentinel, a direct-child stderr pipe (AD write deadlines), discarded stdout and exact hook exit status, exact wrapper/escapes, batch boundaries/trailing LF, repeated wake, Stop, sentinel, missing hooks, foreign path, displayed hold/release, same-conversation covered reconnect across manual and ordinary (`at-once`) resumes without consumed-control replay, conversation-owned history/cursor restoration, 1/94-consumed-command initialization/dispatch controls and invalid/missing/truncated control-history refusal and legacy typed input; covered-only unattributed exit records for TERM/INT/HUP (original signal status), single-PID SIGTERM within one second in covered and legacy read-loop/foreground-hook states with no spawn timeout, plus R15 covered pty TERM/HUP controls using the request/ready/released handshake to hold the journal lock past the read alarm (asserted hold at least 0.1 s; survivor State/SigBlk on failure), a covered SIGTERM row adding 0.25 s before unlock, and a covered no-request SIGTERM control releasing only after observed worker exit with no record; uncaught failure and SIGKILL no-record controls, hook settings, cursor/control refusal, receipt mismatch, duplicate held input, fixture I/O, malformed wake, nonzero hook, closed stdin, sentinel, pause, linger and explicitly assigned normal exit; no legacy exit records; actual covered/legacy held-head, FIFO, negative-custody, completion and pending predicates across Tests 46/47/50/65/66/67, including covered Pair-order positives before predecessor receipt/Stop, reversed Pair-order and missing receipt/Stop negatives, per-Message receipts/shared Stop and retained Typed predecessor-delivery gating. Refiring is inert in host controls; no AD, tmux or MCP runs. |
| `host-safety.test.ts` | Notice end keeps legacy waiting-only transitions; covered working requires a fresh exact-sentinel record from the same session, instance and worker. Explicit covered resume requires fresh queued-work take-in from the new worker PID/session matched to a new AD request intent and exact fixed part, then actual waiting. Foreign/stale/missing/refused evidence, changed row/request facts and failure to reach the final state remain failures; legacy and server-start resume stay unchanged. Reconnect collection covers an unattributed predecessor exit plus replacement, self-exit without replacement, absent evidence, legacy no-collection, safe projection and timeout remaining a failure. |
| `stub-submission-audit.test.ts`, `fmk-texts-entries.test.ts` | AD-selected route with matching request/part/session/hash/time, missing/foreign take-in refusal, covered FIFO Pair order and per-Message receipt controls, ordinary-to-manual history, receipt/control timing, recovery history and unchanged legacy evidence. Direct-extraction stub audit controls exercise actual held/readers/metadata/submission-loop code with real hook-file growth then stable pairing, non-retry parse/size/other-site errors, fixed labels/count, legacy reader bypass and the unchanged 20-second/100-ms deadline. |
| `covered-fixture-bursts.test.ts` | Recorded covered burst replay, `fifo`/`held` Pair order and exactly-once faults, shared Stop, early Held intents, Memory Hold release and physical snapshot order; `held-items` versus strict `undispatched`/`pending`, wake-bound ordinary Stop and conservative ID-less completion controls, specific/default predicate reasons versus generic evidence-read failures, distinct manual-wake receipts/duplicate refusal and unchanged Typed jq ordering. Synthetic evidence and inert extracts only. |
| `manual-burst-consumers.test.ts` | Actual receipt observer, scratch-path checks and persisted inert manual-stub declarations compose with real scenario failure/image/HOME/stub-directory/receipt-transport declarations and a remapped image marker. Separate fake container HOME and scenario root, `runInFakeHome` observer launches with verified home/payload output, seven image/root/bin/work/TMPDIR/state/symlink-control refusal controls, and retained staged/early-Stop/duplicate/unobserved-control negatives. Per-Message `covered`/`wake_ended` results and separate receipt/Stop counts drive recovery/Test 46/47/50/74 callers; whole-wake drains finish before reconnect. No native AD, tmux, image entrypoint or lifecycle hooks run. |
| `shared-stub-lifecycle.test.ts` | Deterministic pre-crash Held-tail take-in by the old worker after the head Stop, actual shell release-before-reconnect/one-wake/no-tail-yet ordering, hook identity/order and closed-wake refusals, pre-connect submission refusal on the residual-wake path, and assertions for every timeout cause, including with completed historical wakes. Covered reconnect through transient missing/ended/pending to a replacement worker and new MCP connection, same identity/cwd, bounded no-resume/dead-worker failures, invalid cursor, strict wrong-hash/duplicate receipt refusal, shared-clock deadline/timer checks, no runtime injection in shared-recovery scripts, per-client in-process tracing with no extra AD calls, server-log outcome projection, PID/session/time-bound exit summaries, absent-evidence wording without inferring an unattempted reconnect, leakage controls and covered-to-legacy trace disarming for both legacy row shapes. Synthetic evidence only. |
| Test 0 `stub_covered_transport` | Complete worker and fake registered direct-child hooks in the image requiring a stderr pipe and ignoring stdout: ordered batch receipts, exact UPS wrapper, Stop and sentinel SessionEnd. |

| Mode | Fixture behavior |
|---|---|
| `at-once` | Reports in immediately; default for ordinary launches. |
| `silent` | Does not report in; used for pending/liveness scenarios. |
| `startup-trust` | Holds at an explicit trust dialog until the test operator answers. |
| `dev-channels` | Explicit development-channel dialog fixture; never autoanswered. |
| `unrecognised-dialog` | Human/test-operator dialog for pending grace/bound and stuck-launch scenarios. |
| `folder-trust` | Uses the isolated trust fixture; any remaining dialog requires an operator. |
| `transcript-on-first-message` | Defers transcript creation until the first ordinary input, for resume/transcript cases. |
| `linger-on-exit` | Reports SessionEnd then stays alive until the harness releases it, for checked recovery cases. |
| `slow-exit` | Reports SessionStart immediately; on the exit sentinel, reports SessionEnd then waits 3 s before exiting, so test 4 exercises its exit barrier. |
| `exit-on-pause` | Reports in immediately; on `pause`'s `/exit` reports SessionEnd, closes its MCP session and exits 0, as Claude Code does, for clean-exit cases. |

`stub_mode`, `stub_dialog_delay`, `stub_press_enter`, `stub_type_line` and `stub_release` are harness-only controls under `SCENARIO_ROOT`. They must not become production screen observers. Lost-create-reply scenarios retain AD pending/launch-window, normal retry and checked recovery assertions. No fixture depends on a production approver or pending pane lap.

Every launch (not a `--version` call) is recorded twice beside the stub, each record appended under `flock` so concurrent stubs do not interleave, and a failed write reported on standard error without changing anything else. `stub-claude-launch-args` holds one line per launch, each argument shell-quoted (`printf %q`). `stub-claude-launches.jsonl` holds one JSON object per launch, `{"cwd": <resolved working directory>, "instance_id": <AGENT_DIRECTOR_INSTANCE_ID, or "">, "argv": [<each argument element, whole>]}`, so a scenario reads one launch's elements exactly with `jq`. Test 49 reads it for each persona's `--model=`/`--effort=` elements and `--resume`.

Hooks report SessionStart/SessionEnd through the scenario's AD configuration. Scenario evidence uses those authoritative rows, shim calls, queue records and exact transcript receipts. Terminal contents and native prompt/compaction markers do not establish readiness or lifecycle and are omitted from diagnostics.

### Slack stub

`tests/integration/fixtures/slack-stub-server.ts` is a Bun HTTP and WebSocket
server on 127.0.0.1 that stands in for Slack, because real Slack is not
reachable in the container. Test 0, Tests 10, 12 and 29 and the fmk
scenarios start it in the background and point the server at it through the Slack API base URL override, an environment
variable for the integration suite only (see Environment Variables in
`docs/architecture.md`). The server honours it only for an
`http://127.0.0.1…` or `http://[::1]…` URL, and the stub listens on
127.0.0.1.

- It answers `auth.test` and `bots.info` with team/app/bot/user identity per
  token, and `apps.connections.open` with a WebSocket URL that sends `hello`.
  `users.conversations` has explicit memberships and cursor-keyed raw pages;
  its default is a valid empty inventory page, not generic success. Other Web
  API methods return the shapes CSCB reads. Request observations sanitize
  cursor/types/team fields, and pushed authorization identifies the issuing app.
- A control file (or `POST /_control`) sets each token's answers by token
  suffix: refused auth, a handshake to a closed port, and so on. The scenario
  rewrites it to switch answers mid-run.
- Every request is one JSONL line in a record file, labelled with the persona
  the scenario assigned to the token and a token hash, never the token. A
  `chat.postMessage` line keeps its `text` whole, with token-like text
  redacted (`slack_posts` reads them); every other method's `text` is cut at
  300 characters.
- It is self-contained: it loads only Bun and `node:` built-ins, never `src/`
  or a test helper, as the container copies `tests/` without `src/`
  (`tests/host-safety.test.ts` pins its static imports). It holds no token:
  its source has no token-like literal, and it never writes or prints a token
  value (only the token's kind and the first 12 hex digits of its SHA-256) or
  a control `suffix`.
- [`slack-stub-server-files.test.ts`](slack-stub-server-files.test.ts) covers
  configured-reply metadata, legacy and opt-in upload digest/destination
  records, exact file-share evidence and bounded synthetic TLS/CONNECT controls.
  Native file-transfer acceptance remains separate, in the
  [Test 78 serving gate](#serving-codex-bot-test-78).
- Test 0's `slack_stub_record` leg checks the record's text cut and token
  replacement. In this once-invoked leg, a bounded multi-file
  `files.completeUploadExternal` request must answer `ok: true` with every
  distinct requested file ID and exact title in request order; exact answer
  equality rejects a first-file-only response. The leg restores the API override
  and scans records and captured output for leaks on success and failure.

  This contained Test 0 evidence is separate from the unit suite, the wiring unit probe's real
  `filesUploadV2` request/forwarding checks and registry reply-files confirmation
  and ownership checks.
- Test 10 exercises the stub end to end; Tests 29 and 50 exercise its push
  control end to end (see below), and Test 50 its `users`, `channels` and
  `replies` lookups. Test 20's whole-text checks exercise its `chat.postMessage` record.

The push control. `POST /_push` sends one Socket Mode
`events_api` envelope, shaped as Slack's, to a persona's open WebSocket, so a
scenario can deliver an event to CSCB as Slack would. The stub's header is
the full statement; `slack_stub_push` (see Scenario helper) is how a scenario
calls it. The body is one JSON object:

```json
{"label": "alpha", "event": {"type": "message", "channel": "C…", "channel_type": "channel"}, "envelope": {"is_ext_shared_channel": true}}
```

- `label` (required, a non-empty string) is a token label of the control in
  force, matched against the label each WebSocket opened under.
- `event` (required, a JSON object) is the inner event, sent unchanged as the
  payload's `event`.
- `envelope` (optional, an object) may set only the payload's
  `is_ext_shared_channel`. Every other envelope and payload field is fixed or
  generated by the stub: `type` `events_api`, `accepts_response_payload`
  `false`, `retry_attempt` 0, `retry_reason` empty, payload `type`
  `event_callback`, the stub's own `team_id` and `api_app_id`, `event_time`
  the push's time in seconds, and an `envelope_id` and `event_id` unique per
  push.
- The flag has four cases. No `envelope`, or `{}`, sends it as `false`.
  `{"is_ext_shared_channel": <value>}` sends the value as given: `true`,
  `false`, or any non-boolean JSON value (`null`, a string, a number, an
  object). `{"omit": ["is_ext_shared_channel"]}` leaves it out of the payload.
- The envelope goes to the label's newest open WebSocket: the one opened last
  among its sockets open now. A closed or closing socket is never chosen.
- A push carries no token, and `/_push` reads none.

The answers. A refused push sends nothing.

| Status | Body | When |
|---|---|---|
| 200 | `{"ok":true,"envelope_id":"<uuid>","event_id":"Ev…"}` | sent |
| 400 | `{"ok":false,"error":"<reason>"}` | malformed: `not-json`, `not-an-object`, `unknown-field` (a top-level key other than `label`, `event` and `envelope`), `no-label`, `event-not-object`, `envelope-not-object`, `envelope-field-fixed` (an envelope key other than `is_ext_shared_channel` and `omit`), `omit-invalid` (`omit` not a non-empty list naming only `is_ext_shared_channel`, or given beside it) |
| 409 | `{"ok":false,"error":"no-open-socket"}` | the label has no open WebSocket |
| 503 | `{"ok":false,"error":"send-failed"}` | the socket did not accept the send |

Any other method on `/_push` answers 404, as an unknown path does.

The record gains two line kinds:

- `{"event":"push","label","envelope_id","connection_id","sent_mono_ms","event_ts","event_type","channel","channel_type","flag","flag_value"}`,
  once per sent push, written right after the send and so before CSCB's
  ack. `event_ts` is the Slack event's timestamp. `event_type`, `channel`
  and `channel_type` are the event's `type`, `channel` and `channel_type`
  (null when not a string). `flag` is `false`, `true`, `non-boolean` or
  `absent`, and `flag_value` the JSON text of the flag as sent (`"true"`,
  `"\"yes\""`, `"null"`, …), null when the flag is left out. The line
  carries no `event_id`. CSCB's ack is not a `push` line: it is the existing
  `ws-message` line carrying the push's `envelope_id`, `connection_id` and
  `ack_mono_ms`. `connection_id` is a generated UUID independent of tickets
  or credentials, shared by that socket's push and ACK records.
- `{"event":"push-refused","label","reason"}`, once per refused push, its
  `reason` the answer's `error` and its `label` null when the push named
  none.

Neither line carries the event's text. Every value either copies from a push
has token-like text replaced by `<token>` and is cut to at most 100
characters.

A live start also launches each persona through the real agent-director
under the stub `claude` (see The stub worker), and stops with `--stop-bots`.
Tests 10 and 12 put `fixtures/stub-claude.sh` first on `PATH` as `claude`
themselves, as Test 4 does, with no session client beside it. Tests 29 and 50 do
the same with a regular-file copy of `fixtures/stub-mcp-session.ts` beside
the stub (`SCENARIO_STUB_DIR`, under `SCENARIO_ROOT`), so each persona's stub
opens an MCP session. An fmk script's start finds the copy `scenario.sh` put
first on its PATH, with the stub's MCP session client beside it.

Tests 29 and 50 start the stub with `--record` and `--control`, as Tests 10 and 12
do. In Test 29, `slack_stub_push` sends each event; `queue_accepted` reads durable
acceptance from the persona's queue, and `stub_session_call` calls
`set_channel_delivery`; `stub_session_list_tools` obtains the actual offered
tools. Acceptance alone does not prove transcript delivery.
The scenario waits for all fixed parts' receipts before its restart, saves
the pre-restart acceptances, and checks the retained dedupe facts after
startup compaction.

Test 50 posts alpha's Tool Posts through `stub_session_call`'s `reply`,
then rewrites the whole control file (users, channels and replies) and waits
for the stub's `control` record before each push. Each `slack_stub_push`
waits for the push's own `ws-message` ACK. alpha's stub runs the opt-in
`displayed-states` mode, selected in the scratch modes file: each typed item
fires the real UserPromptSubmit hook and is held until the script appends
`receipt` to the stub's per-session control file, which writes the
transcript record and fires the real Stop hook. AC8 instead appends
`receipt-only`, which writes the record and leaves the turn open, reacts
through `stub_session_call`, then appends `stop`, which fires Stop. A typed tag is proven from
the queue's `delivered` receipt and the transcript record it names, compared
with a tag the script writes out attribute by attribute. Every negative count
is read after the event's ACK or durable outcome and a later item's
delivery on alpha's connection. The pre-restart journal is saved for the
closing reads.

For, Test 29 reads every `server.log*` after the writers stop
and compares the exact `message-received` Counter against its complete
accepted set by persona, source, conversation, timestamp and sender. It
requires one diagnostic for each accepted item, none for refused inputs or
nonrecipients, one total for a paired `message` / `app_mention` input, and one for each
shared recipient. `via` is checked in queue evidence. The direct-DM export keeps
received/delivered metadata, queue receipt metadata and the matching actual
transcript tag before cleanup.

### Slack acknowledgement burst

`test-31-fmk-ack-burst.sh` runs through CI containers with an exclusive
performance guard under `/ci`, or last in the kit's one `--exclusive`
scheduler timing batch after test-1 and the bursts. It uses no burst driver.
It has one silent stub bot and production delivery timers.

It submits 1,000 distinct events
concurrently, without waiting for an ACK between submissions. Each has a
unique envelope ID and event ID; the intended channel/timestamp set must
match all 1,000 durable acceptances exactly. Before submission, explicit
Slack-side membership is discovered and the bounded production readiness
wait completes; configuration alone supplies no membership evidence.

For every event, elapsed time is `ack_mono_ms - sent_mono_ms` on the Slack
stub process's monotonic clock. The start is captured immediately before
WebSocket send; the end is captured when the actual WebSocket ACK arrives,
before parsing or record I/O. The check matches envelope ID, socket UUID
and persona label, requires send-before-ACK record order, and rejects
missing, duplicated, mismatched or late ACKs. Every elapsed time must be
between 0 and 3,000 ms; the 30-second observation deadline does not relax
that bound. The `/_push` HTTP response proves submission only.

Before asserting the deadline, the script prints every numeric elapsed
interval in push order and a timing summary, including the maximum, p95,
over-limit count and negative count. These lines remain available on a
deadline failure. Timing measurements are enabled and the summarizer waits
positively for complete ACK/append evidence for all 1,000 events from one
read per poll. Only newline-terminated rows enter that observation; an
unfinished unrelated tail is ignored. The accepted numeric summary is
retained and printed without reopening the live recorder. Bounded
`recorded: ack-burst` lines
print append count, group-size distribution, fsync p50/p95/max/sum and share
of append time, append-wall ratio, receive_to_ack p95/max and host/container
`io-pressure` some/full deltas (microseconds), sampled before and after the
burst. Absent pressure counters print `unavailable`; missing/empty/invalid
measurement records explicitly fail. The 3,000 ms limit is unchanged and
there is no retry. A successful check also prints the outstanding-item
summary and a final elapsed wall time:

```text
ACK burst elapsed_ms (push order): [<1000 measured intervals>]
ACK burst timing: acked=1000 max_ms=<measured maximum> p95_ms=<measured p95> over_limit=0 negative=0
ACK burst: sent=1000 acked=1000 outstanding=1000 max_ms=<measured maximum> p95_ms=<measured p95> over_limit=0
```
Successful completion deliberately retains exactly 1,000 outstanding items
through server shutdown until scratch cleanup. It asserts no typing,
connected MCP session, receipt, delivered diagnostic or receipt reaction;
the silent bot makes no model calls. This proves Slack acknowledgement
latency and retained intake under load. Test-44's durable-store p99 on actual storage and
real-agent transcript latency have separate proofs.

Record the measured script duration from the container `/ci` run; no
measurement is inferred from unit checks. An absent duration-table entry
uses the runner's default estimate until that run supplies its refresh
block (see [The duration table](#the-duration-table)).

### Verdict file format

The host runner (`scripts/ci-run.ts`) writes `verdict.txt` last by renaming
a temporary file in the [run directory](../docker/README.md#ci-run-cleanup).
Shards write only their own files.

The first line of `verdict.txt` is the runner's verdict, a single plain
line without decoration or embedded newlines. The verdict reader
(`scripts/ci-verdict.ts`) reads only that line from the file and checks it
against the invocation. For a bare `PASS` it also checks `results.json`
before reporting success.

Normally the runner puts details in `runner.log`, each shard's
`shard-<k>/docker.log`, `summary.txt` and `results.json`. It masks secret
values in the verdict, summary and results. If a late protected scan
cannot certify the batch, only a failure verdict may remain.

Use the [filtered report](../.claude/skills/ci/SKILL.md#4-report) with
the saved arguments. Never relay an interrupted log tail or reconstruct
arguments from it.

A refused run writes no verdict: it records its refusal in its status file
instead, and the reader reports it as `NOT RUN: <reason>`. Besides the
validation refusals above and admission's refusals (see `docker/README.md`),
these three come from the run's own steps, each ending in the error on one
line (the skill's refusal table, in `.claude/skills/ci/SKILL.md`, says what to
do for each kind of refusal, the base-image, packing and read-back ones
included):

- `NOT RUN: docker does not answer: <error>`, before anything is built;
- `NOT RUN: the admission lock <path> could not be taken: <error>`, for a
  failure other than the lock being busy;
- `NOT RUN: the run's reservation could not be written: <error>`.

The reader alone turns a verdict into `/ci`'s report and exit code; the `/ci`
skill (`.claude/skills/ci/SKILL.md`) documents them.

#### The pass condition and the four shapes

The runner requires test-1 to pass in every shard used and each other
expected script to pass once. Any failure, including an out-of-memory
line or a `notrun` script, prevents a pass. A bare `PASS` also requires
exactly one verified Test 41 pass after test-1 on its own normally ended
shard, with matching model, release and image evidence.

| Run | Verdict |
|---|---|
| Full, without `--inject` | `PASS`, or a line beginning `FAIL: ` |
| Selective (SCRIPT or `--ad-candidate-dist`) | `SELECTIVE (<scripts>): PASS` or `SELECTIVE (<scripts>): <FAIL line>` |
| Injected (an `--inject`) | `INJECTED (<faults>): ` followed by the line the run would otherwise write |
| Selective and injected | `INJECTED (<faults>): SELECTIVE (<scripts>): …` |

`<scripts>` is the run's scripts as number forms (`test-<n>`) in canonical
order, separated by single spaces: the selection, its prerequisites (taken
transitively) and test-1. `<faults>` is the run's normalized faults, in
order, separated by single spaces.

Only a gate-eligible invocation can produce a bare `PASS`. The runner
treats missing gate evidence or inconsistent inputs as an internal error.
Examples include a passing run with a failure line, a failing run with
none, or a top failure line without `FAIL:`.

A recorded run-level stop takes precedence over
`FAIL: ci-run: internal error: <error>`. Selective and injected runs keep
their wrappers, and the reader rejects a bare `PASS` from either.

For a full `PASS` the reader independently validates the retained
`results.json`, including the Test 41 proof, run ID, exact arguments and
runner PID when available. Missing or inconsistent proof gives exit 1
and [keeps the evidence](#the-in-container-runner-and-the-in-shard-files)
even when the runner reported success.

A failing script contributes its first `FAIL:` line or the fallback below.
A single shard runs serially with the selected failure mode. A full
`--keep-going` run still needs complete passing coverage and successful
integrity and cleanup checks.

#### Script lines

- A failing script's line is the first line of its log that begins `FAIL:`,
  verbatim and never re-prefixed.
- With no such line, or no readable log, it is
  `FAIL: <file name>: exited non-zero without explicit FAIL line`.
- A failing prerequisite is charged to itself; its dependents in that shard
  are `notrun` and add no line of their own. The run fails.
- Fail-fast stops at the shard's first failure. Keep-going retains failures
  and runs independent scripts after verified cleanup, but login safety
  failures block reuse. A skip (`notrun`) fails the run with an optional
  `notrunReason` and no separate script failure line.

#### Shard end lines

A readable end marker in retained results means a normal end, even if
an ordinary container exited after `done`. Its exit code gives no cause.
A failed [dedicated login handoff](#the-in-container-runner-and-the-in-shard-files)
withholds the marker, so even completed scripts cannot prove a normal end.

Any other shard gets one cause, the first of these that applies:

| # | Cause | When |
|---|---|---|
| 1 | `wall-time limit of <m> min exceeded`, `killed`, `stopped by interrupt`, `stopped by memory watchdog` or `stopped by run deadline` | the runner fixed the cause itself, before the stop it made: its limit, a fault, or a run-level stop |
| 2 | `container failed to start: <detail>` | the container could not be started |
| 3 | `image marker missing` | the container exited 2 and its Docker logs hold the marker refusal line |
| 4 | `container exited <code>` | the container exited on its own |
| 5 | `result file unreadable` | `result.txt` cannot be read, or holds a malformed line |
| 6 | `no result file` | none of the others applies |

A stop the runner makes has its cause fixed before it stops the container;
it is never read from the exit code that stop produced. A shard not yet
created when a run-level stop occurs takes that stop's cause.

The end line takes one of two forms:

- `FAIL: <file name>: <cause> in shard-<k>`, when `result.txt` shows a script
  started but not ended and the cause is the wall-time limit, `killed`, a
  `stopped by …` cause or `container exited <code>`. It is that script's
  failure.
- `FAIL: shard-<k>: <cause>` otherwise, a failure charged to the shard's
  pseudo-slot rather than to a script. `container failed to start`,
  `image marker missing`, `result file unreadable` and `no result file`
  always take this form.

Each assigned script without a result is `notrun`.

#### Out-of-memory lines

A shard had a kill when any of its readings shows one. Its line is:

- `FAIL: <file name>: killed for out of memory in shard-<k>`, when a script
  was in progress at the first reading that showed the kill;
- `FAIL: shard-<k>: killed for out of memory` otherwise, even if every script
  in it passed;
- `FAIL: shard-<k>: out-of-memory status unreadable`, when the final reading
  could read neither source and no earlier reading showed a kill, even for a
  shard that ended normally with every script passed.

A shard gets at most one out-of-memory line, which takes the place of any
other end line of that shard; its scripts' own results stay as recorded. The
cap and how it is set are in `docker/README.md`.

#### Integrity failures

`FAIL: integrity: <check>: <detail>`, the detail naming the shard(s) or the
run directory. The checks run in this order: `fault-fired` (injected runs
only), `schedule-coverage`, `isolation-mounts`, `isolation-config`,
`results-canary`, `results-ownership`, `image-drift`, `name-collision`,
`result-coverage`, `package-hash`, `dependency-set`, `secret-scan`.

- `isolation-mounts`, `isolation-config` and `image-drift` fail for a started
  shard with no inspection data, with the detail
  `shard-<k> could not be inspected`.
- Unsafe names or incomplete protected scans use a
  [fixed failure](../docker/README.md#codex-admission-login-and-scratch-lifecycle).
  A completed scan can retain checked diagnostics after removing matches.
- Ordinary `secret-scan` failures name files without showing the value.
  `FAIL: integrity: secret-scan: <file(s)>` lists matches, followed when
  applicable by `FAIL: integrity: secret-scan: <path(s)> not readable`
  for unreadable paths. If integrity checks themselves fail,
  `FAIL: integrity: secret-scan: the integrity checks could not run: <error>`
  stands alone.
- Missing evidence from a shard that ended abnormally, or whose test-1 failed
  or did not finish, is no integrity failure; that shard's own line stands.
- `schedule-coverage` is skipped when the run stopped, or its build failed,
  before the shards were scheduled. `fault-fired` is skipped on an image build
  failure and on a run-level stop before the end-of-run sequence. The summary
  names each skipped check.

#### Run-level stops

- `FAIL: interrupted: <signal>`, the signal being `SIGINT`, `SIGTERM` or
  `SIGHUP`.
- `FAIL: run deadline: <phase> still running at the <m> min deadline`, the
  phase being `build`, `shards` or `merge`, and m the deadline's minutes from
  the start, rounded to the nearest whole minute, halves up.
- `FAIL: memory watchdog: pod non-reclaimable memory <x> GiB reached the <y> GiB stop line (<ceiling source>; <per-shard detail>; reclaimable page cache excluded)`.
  x is the pod non-reclaimable memory at the sample that reached the stop line, and y
  is that stop line (the ceiling less 0.5 GiB), each to one decimal place.
  The ceiling source reads `85% of the <L> GiB pod limit` or
  `/ci-live's 40 GiB line, /ci-live run <PID> active`. When no active
  `/ci-live` run has a PID, the name of what showed the run, normally its
  `cscb-live=1` container, stands in for the PID. The per-shard detail gives
  each running shard's memory in shard order
  (`shard-1 1.1 GiB, shard-2 unreadable`) or reads `no shards running`.

The first stop decides the run-level line; later ones change nothing. A stop
before the end-of-run sequence gives every shard that had not ended, started
or not, the cause `stopped by interrupt`, `stopped by memory watchdog` or
`stopped by run deadline`. A stop during that sequence changes no shard's
cause; its line still becomes the verdict.

An error of the runner's own after the run started, in its steps or while it
composes the end files, is no stop but takes the same place:
`FAIL: ci-run: internal error: <error>`, the error on one line. The runner
ends the shards, runs the end of run and keeps the run directory and
`runner.log`; report it as a runner bug. A recorded run-level stop wins over
it, whenever it came.

#### Image build lines

- `FAIL: image build: base image build failed (exit <code>)`
- `FAIL: image build: test image build failed (exit <code>)`

A build that a run-level stop ended writes neither: the stop's line stands.

#### Which line is the verdict

The runner lists its failures in `summary.txt` and `results.json`'s
`failures`, with shard numbers where applicable. Its verdict takes the
highest-ranked one. A [reader rejection](#the-in-container-runner-and-the-in-shard-files)
after a runner PASS has no entry in that ranking.

| Tier | Failures | Order within the tier |
|---|---|---|
| 1 | the first run-level stop, else an internal error | one at most |
| 2 | an image build failure | one at most |
| 3 | integrity failures, each with its shard where the check names one | check order (listed above) |
| 4 | out-of-memory lines, both kill forms and `out-of-memory status unreadable` | by shard number |
| 5 | other `FAIL: shard-<k>: <cause>` lines | by shard number |
| 6 | script failures, `… in shard-<k>` end lines included except the out-of-memory form (tier 4) | canonical order; test-1's by lowest shard number |

### Adding a new test

A script that follows the naming rule (see
[Script names, prerequisites and canonical order](#script-names-prerequisites-and-canonical-order))
runs with no other edit: `/ci` finds it in every run, and it runs in whichever
shard the assignment gives its scheduling unit. Make no runner edit: leave
`tests/runner.sh`, `scripts/ci-run.ts`, `docker/entrypoint.sh` and the `/ci`
skill as they are.

There are exactly two optional steps, 4 and 5 below: a prerequisite line and a
duration-table entry.

1. Write the scenario document in `testplans/` (the source of truth — describes
   what is being tested and why, in human prose).
   A self-describing scenario with no separate document (as Test 0 and Tests 5 onwards) skips this
   step: its header comment lists what it checks, and its expected log
   fragments are taken from `src/` in the header or a constants block.
2. Add `tests/integration/test-N-<short-name>.sh`, with `N` the next unused
   number, with no leading zero. Required shape:
   ```bash
   #!/usr/bin/env bash
   set -euo pipefail
   TEST_NAME="test-N-<short-name>"
   # shellcheck source=lib/scenario.sh
   source "$(dirname "$0")/lib/scenario.sh"
   # ... write_config, start_server, wait_for_* assertions, stop_server ...
   echo "PASS: ${TEST_NAME}"
   ```
   Every pass criterion must be an explicit bash assertion that calls
   `fail <step>`, which prints `FAIL: <test-name>: <step>` to stderr and exits
   non-zero. Follow the helper's contract (see Scenario helper). Nothing but
   the shebang, comments, `set` options and literal assignments may come
   before the source line: the helper's image-marker check must be the
   script's first step (`tests/host-safety.test.ts` checks this). A script
   that does not source the helper starts with its own marker check instead,
   as Tests 1 to 4 do.

   An fmk scenario is named `test-N-fmk-<short-name>` (`TEST_NAME` carrying
   `-fmk-`). Sourcing the helper then gives it its own HOME, agent-director
   install and store, tmux server and shim (see fmk mode under Scenario
   helper), on the release. To start on agent-director 0.10.0, set
   `SCENARIO_AD_START=0.10.0` on its own line before the source line. It
   follows Rules for every fmk scenario and ordinarily ends with the three closing
   assertions, in the script's own shell, before its PASS line:
   ```bash
   # ... start_server --live, cscb_run, ad / ad_capture as the human, assertions, stop_server ...
   assert_no_server_tmux
   assert_no_cscb_include_finished
   assert_no_cscb_delete
   echo "PASS: ${TEST_NAME}"
   ```
   The exact six Codex D1 entrypoints use `assert_codex_d1_safety` before PASS
   instead, with no server start; see Closing assertions. New fmk names keep
   the ordinary three assertions unless the shared exact-name selector is reviewed.
3. Make it executable. The runner picks it up by name and runs every
   `test-*.sh` through `bash`, so the mode bit is not what makes it run.
4. Optional: when the script depends on state another script leaves, add a
   `# ci-requires:` line to its header comment block, the `#` lines right
   after the shebang. Its form, place and refusals are in
   [Script names, prerequisites and canonical order](#script-names-prerequisites-and-canonical-order).
5. Optional: add the script's duration-table entry. A script with no entry
   still runs, with the default estimate of 2400 s; add its entry from the
   block a later run prints (see [The duration table](#the-duration-table)).
6. Name the script in the Layout above, in the same change, by its whole file
   name with a one-line comment on what it checks. `tests/shipped-docs.test.ts`
   fails while any `tests/integration/test-*.sh` on disk is
   not named in this README. When a script is removed, record it here by its
   test number and what replaces it, never by its file name: the same check
   fails on a `test-<n>-<name>.sh` this README names that is not on disk (the
   `test-N-<short-name>.sh` template above names no script). Delete its line
   from `tests/ci-durations.tsv` in the same change: the unit suite fails while
   the table lists a script not on disk.
7. Run `shellcheck tests/integration/*.sh tests/integration/lib/*.sh tests/runner.sh`
   from the repo root. `tests/integration/.shellcheckrc` lets shellcheck follow
   the helper without `-x`. The suite must stay warning-free.

### The duration table

`tests/ci-durations.tsv` holds each script's expected wall time in seconds.
The runner uses it to balance the run's scheduling units across shards and to
set each shard's wall-time limit. Scheduling reads the copy in the run's pinned
test image.

Test 35's estimate is 740 s: the prior 650 s, including one default Messages
waiting grace, plus 60 s allowance for launch-retry settlement before deliberate
pauses (30 s after the earlier launch and 30 s after its zero-grace restart),
and up to 30 s for three bounded old-life exit barriers before native resumes.
Test 47's estimate is 690 s: the prior 660 s, including two default notice
graces, plus 30 s for case F's startup retry to stop before ending alpha.
These are scheduling estimates pending a contained rerun.

Every shard starts with test-1's estimate, since test-1 runs first in each,
and a unit's estimate is the sum of its scripts' estimates. Ordinary units are
placed longest first into the ordinary shard with the smallest expected total.
Dedicated Codex units occupy the remaining shards with test-1 only.
Ties between units go by the canonical order of each unit's first script and
ties between shards to the lowest shard number, so one table, one set of
scripts and one N always give one assignment.

A shard's limit is 2 × its expected total + 15 min, and at least 30 min,
counted from its container's start.
`--shard-timeout <minutes>` sets every shard's limit to its value instead,
with no floor.

#### Format

The first line is the header `script<TAB>seconds`. Every other line is
`test-<n><TAB><seconds>`: a script's number form, one tab, then a whole number
above 0 and at most 9007199254740991, keyed by number form so renaming a
script's slug keeps its entry. The lines follow canonical order (see
[Script names, prerequisites and canonical order](#script-names-prerequisites-and-canonical-order)).

Lines are split at LF, and the final LF is optional. A line holding a CR
matches no form. The file's first lines (the gaps are tabs):

```text
script	seconds
test-1	23
test-2	1
test-3	21
```

#### Defaults and notes

No table content ever skips a script. A bad line is ignored and noted, a
script with no entry gets the default estimate, and an unreadable table gives
every script the default. Every note begins
`duration table tests/ci-durations.tsv`, and a note about one line gives its
line number.

| Case | Effect |
|---|---|
| The table is missing or cannot be read, or its first line is not exactly the header (an empty file included) | Every script gets the default estimate, 2400 s, with one note |
| A malformed line: empty, holding a CR, with no tab, with no number form before the first tab, or with seconds that are not a whole number above 0 or are above the bound | Ignored and noted |
| A line for a script an earlier well-formed line already lists | Ignored and noted; the first is used |
| A line for a script not in the test image's script list, such as a removed script | Ignored and noted, and left out of the block |
| A line whose script sorts before the script of an earlier used line | Used and noted |
| A script with no entry | The default estimate, 2400 s, with no note |

#### Refreshing the table

Every run that got the pinned test image's script list holds the duration-table
block in its `summary.txt` and its timing summary. The `/ci` report prints the
timing summary after a full or selective PASS. A run that never got that list
has no block, no `slow:` lines and no table notes.

The block follows one introducing line, where `<k>` is the number of block
lines:

```text
duration table block, the next <k> lines: paste them as tests/ci-durations.tsv to refresh the table
```

The block is the header, then at most one line per script in the pinned list,
in canonical order:

- A script that passed gets this run's time, rounded up to whole seconds and
  at least 1. test-1 runs in every shard, so it gets its highest time, and
  only when it passed in every shard.
- Every other script keeps the entry the run read from the table and used, or
  has no line when there is none. An ignored line's entry is not carried, nor
  is any entry of an unreadable table.
- An entry for a script not in the list is left out.

A selective run's block is therefore safe to paste: the scripts it did not run
keep their entries. Those carried-forward estimates are not measurements
from this run.

To refresh, paste the block's lines (not the introducing line) over the whole
of `tests/ci-durations.tsv` and commit it as an ordinary change; the runner
never writes the table. `tests/ci-run-schedule.test.ts` checks that the
committed file parses with no note, so a paste that lost its tabs fails the
unit suite; it does not check the seconds.

For a refresh assembled from authorized passing selective runs across
[both lanes](#two-lane-integration-procedure), collect only rows for scripts
that actually passed in each contributing run. Keep provenance for every
chosen script/row: lane, run identity, commit and diagnostic state. Require
the complete intended workload set on the final source with diagnostics
unset; use the highest contributing measured test-1 row, each contribution
having passed test-1 in all its shards. Assemble one canonical tab-separated
table from the actual printed measurements, with the existing header and
number-form keys. Do not divide old totals, guess missing rows or treat
carried-forward estimates as fresh evidence.

Sequentially pasting lane blocks is insufficient: later blocks can carry
older estimates for scripts measured in an earlier lane. The ordinary
single-run paste above remains valid for retaining untouched estimates;
complete measurement coverage requires the provenance merge. Refresh after
all contributing runs pass; timing data alone establishes no default-full
PASS or runtime acceptance.

A `slow: <file> took <s> s, estimate <e> s` line names a script whose time was
more than 1.5 × its estimate (the default for a script with no entry), its
time rounded up to whole seconds. test-1 is judged once, with its highest
time. A `slow:` line does not fail the run; only reaching the shard's limit
does. It means the table is stale: the balance across shards gets worse and
the limits get tighter, so refresh it.

### What does NOT belong in a test script

- Anything requiring LLM judgment ("did this response look reasonable").
- Pane scraping, tmux capture, JSONL transcript parsing. Whose call a shim
  log line records is read from its parent process (the closing assertions,
  `cscb_ad_calls`, `cscb_ad_count`), never from a pane. The harness's tmux
  steps (see Harness-only steps) play the human; they are never assertions
  made by reading a pane's text.
- For `-fmk-real-` scripts only permits the bot's native
  transcript through `fixtures/transcript-receipts.ts`, importing the packed
  production matcher, and pane reads through agent-director `read-pane`.
  Evidence stays within that bot's transcript, server/shim logs and Slack
  record; observations print as `recorded:` lines, never `/test-results/`
  artifacts. AI field comparisons belong only to the explicit heavy leg.
- Automatic scenario reruns, fix-it-yourself logic, or self-healing. A test is a strict assertion.

### Fault injection

A fault makes a run fail on purpose, to prove that the runner catches the
failure. The fault controller is in `scripts/ci-run.ts`, section 16 (Faults).
Faults are written here in their normalized form: a script is given by its
number form (`test-23`), and k and j are shard numbers.

**Activation.** Faults come only from `/ci --inject <fault>` arguments. No
environment variable or file turns one on. `/ci` with no arguments is the gate
run and never injects, so `/publish` and `/publish-prepare` never see an
injected result.

Each shard is given, as `--fail <file name>` arguments to `tests/runner.sh`,
only the `fail:` faults it acts on. No other fault reaches a shard. An injected
run's verdict carries the `INJECTED (<faults>): …` wrapper, and the verdict
reader exits 4 for it; see Verdict file format for the wrapper.

Which faults are refused, as bad arguments or as not runnable, is part of
`/ci`'s argument checks; this subsection covers only faults that were accepted.

**Each fault.** A fault is due until it fires. Its target shard and its
firing moment are:

| Fault | Target shard | Fires when |
|---|---|---|
| `fail:<script>` | The shard the assignment gives the script; shard 1 for test-1 | That shard reaches the script. The script is not run: it is recorded failed with `FAIL: <file name>: injected failure`, its result-file lines being `start <file name>` and `end <file name> fail 0.000`. |
| `leak:<k>,<j>` | j | Shard j starts with shard k's subdirectory mounted read-only at `/leak-shard-<k>`. |
| `image-drift:<k>` | k | Shard k starts from the drift image: the pinned image plus a label, so another ID with the same content. Shard k then runs normally, so only the `image-drift` integrity check should fail. |
| `retag` | None | The run's `-test` tag moves to the retag image, once every shard's start has been attempted. No other tag changes. |
| `timeout:<script>` | The shard the assignment gives the script; shard 1 for test-1 | The runner first sees the script in progress. It stops that shard as at its limit, with `FAIL: <file name>: wall-time limit of <m> min exceeded in shard-<k>`, m being the elapsed time since the shard's container started, rounded up to whole minutes (at least 1). |
| `kill:<k>` | k | The runner first sees any script in progress in shard k, test-1 included. It takes that shard's final reading, then stops its container with SIGKILL, and the script fails with the cause `killed`. |

A script is in progress when the shard's result file has its complete `start`
line, no `end` line for it and no end marker. When a `timeout:` and a `kill:`
on one shard are first seen at the same reading, the `kill:` fires, whatever
the order of the `--inject` arguments.

**Polling.** While a `timeout:` or `kill:` aimed at a started shard is still
due, the runner reads that shard's result file every 1 s
(`FAULT_POLL_INTERVAL_MS`). That is how even test-1, about 21 s long, is seen
in progress. The runner never polls for faults otherwise: not in a run without
them, and not once the shard has ended or the fault has fired.

**A fault that never fires.** Every fault must fire. One that does not fails
the run with this line, from `fault-fired`, the first integrity check:

```text
FAIL: integrity: fault-fired: <fault> did not fire (<why>)
```

`<why>` is one of nine reasons. In them, k is the shard the fault acts on (j
for `leak:<k>,<j>`):

| Reason | When it applies |
|---|---|
| `drift image build failed (exit <code>)` | `image-drift:<k>`: the drift image's build failed, so shard k started from the pinned image. |
| `retag image build failed (exit <code>)` | `retag`: the retag image's build failed, so no tag moved. |
| `tag move failed (exit <code>)` | `retag`: the `-test` tag's move failed. |
| `shard-<k> never started` | The shard's start was attempted and its container did not start. |
| `shard-<k> started without it` | `leak:` or `image-drift:`: the shard started without the mount or the drift image, with no build having failed. |
| `shard-<k> ended first` | The shard ended before the fault's moment came: for example, a `kill:` whose shard ended before any script was seen in progress, or a `fail:` whose script the shard never reached. |
| `shard-<k> reached its wall-time limit first` | The shard reached its wall-time limit before the fault's moment. |
| `the run was stopped first` | A run-level stop came first, or the run stopped before the shard's start or the tag move was attempted. |
| `<fault> stopped shard-<k> first` | Another fault stopped the shard first, named in its normalized form: a `timeout:` or `kill:` that fired there, or a `fail:` whose injected failure ended the shard before this fault's moment. |

For example, `kill:2` with `timeout:test-23`, test-23 being in shard 2, kills
shard 2 while test-1 runs. `timeout:test-23` does not fire, and its line ends
`(kill:2 stopped shard-2 first)`.

`fault-fired` is skipped on an image build failure, and on a run-level stop
that comes before the end-of-run sequence starts. The summary names it as
skipped. A stop during that sequence skips no check.

**Where to look.** The unit cases for each fault, the tie rule, the polls and
every reason are in the region of `tests/ci-run-results.test.ts`. The live
proof is the final gate's injected `/ci --inject` runs on the development host.

### Escape design: tests that genuinely need LLM judgment

If a future test cannot be expressed as a deterministic bash assertion (e.g.
"did the bot's reply on Slack actually answer the question"), do NOT
reintroduce an in-container orchestrator Claude. The container stays a
deterministic bash harness.

Until a runner change gives it an owned place, a test must not write its
artifact (a transcript, a generated file) under `/test-results/`. That path is
the shard's own subdirectory of the run directory, and the artifact is not one
of the files `results-ownership` allows there, so the run fails with a
`FAIL: integrity: results-ownership: …` line.

Do not add a judgment step to `.claude/skills/ci/SKILL.md` either. The `/ci`
skill holds no logic.

Such a test first needs a runner change in `scripts/ci-run.ts`. That change
gives the artifact an owned place in the shard subdirectory, so
`results-ownership` accepts it. The same change runs the judgment step in the
host runner, once, with no tmux, no orchestrator session and no permission
prompts. The judgment step never goes in the skill.

## Live acceptance plan

`testplans/live-acceptance.md` ("Live acceptance: multi-persona CSCB on a test
workspace") is the manual acceptance run for personas. It is not part of
either suite above:

- **Never in `/ci` or `/release-test`.** Neither runs it: `/release-test`
  runs the three ordered scenarios in `testplans/README.md`; the live
  title deliberately does not. Keep it that way.
- **Two ways to run it.** An operator runs it by hand, or `/ci-live`
  (`bun ci-live/run.ts`) runs it against real Slack in a throwaway container
  that serves as the test host. Its separate `GS-claude`/`GS-codex` pair
  validates native installed-skill setup of a new Codex Bot; both must pass
  together with `GS-complete`, teardown, HOST and the closing scan.

  SR-17.4 also requires the MI's review of both retained instructions files
  and sign-off alongside the native evidence.

  These runner-only rows appear in `results.json` and the per-check table, without
  adding historical Results columns. See [pair commands and prerequisites](../ci-live/README.md#run-the-guided-setup-pair).
  `/ci-live` still leaves S1's terminal checks, 26 and 29b to the
  operator (and 14, 16 and 20 when no second account is configured);
  `docker/README.md` under "/ci-live" lists what it automates and
  how, and `ci-live/README.md` has its setup.
- **Test host and test workspace only.** It runs against a test Slack
  workspace with three persona apps (and a fourth, D, for Part 9), on a test
  host or in `/ci-live`'s container, never on the production install.
- **One ordered run.** A single setup, done only from the README, the setup
  wizard and `config.json`, then numbered checks in a fixed order (one
  crash-and-recover cycle, one reboot, a closing secrecy check) and a final
  teardown. Ordering constraints are expressed by position, so a new check
  goes where its prerequisites hold, not at the end.
- **AC coverage table.** The table at the top maps every live-verified
  acceptance criterion, and the extra live evidence, to the check and step
  that verifies it. A change that adds, moves or renumbers a check updates the
  table in the same edit.
- **No integration script.** The transcription rule above doesn't apply: the
  plan has no `tests/integration/` counterpart, and it must not be turned into
  one. A behaviour the docker suite can check in dry run belongs in a script
  there instead.
- **The plan is `/ci-live`'s oracle.** Each check in `ci-live/checks/` asserts
  its check's Expected list. A change to a check's Steps or Expected, or to
  the run order, updates the matching check in `ci-live/checks/` in the same
  edit.

Guided Setup's unit evidence is synthetic, with injected I/O and scratch
files; it establishes no native PASS. Preserve the separate local Test 78
feature/N3 gate and the native-version qualification. Relevant suites:

| Suite | Responsibility |
|---|---|
| `ci-live-guided-setup.test.ts` | Verifier digest, PATH and selector checks, per-role 0.179.0 launch proof and retained state, installed-skill, generated-config/instructions and own-session/input/reply evidence; raw secrecy despite masking, AD-only guarded input/retirement, ordered wizard/Bot handoffs and seven or fourteen auth checkpoints, pair completeness and D credential restoration. |
| `ci-live-codex-login.test.ts` | Bounded model/key projection, local login ownership/mode/identity, shared lease, exact mounts, survivor refusal, private refresh, conflict and write failures, retirement, publication and late scans. Check standalone parser agreement and zero reads of a successor through aliases. |
| `ci-live-checks.test.ts` | Registration/order, existing framework and baseline checks; GS adds no Results column or production AD call budget. |
| `ci-live-docker.test.ts` | Offline install and checked pin recipes, image and driver wiring, selected-only admission, keep-container refusal, UID, mounts, tmpfs, core and labels. Exercise final package and persona checks on start and restart. Verify cleanup checks the original packing directory before removing it and then the stage. |
| `ci-live-secrets.test.ts` | Protect both login homes and aliases before password reads. Refuse credential selectors, disguised grants and invalid private A–C or staged D files. Preserve password precedence and code-only sign-in. |

Retain the native pair's safe identities, three verified Codex launch
records, nonce/signature rule, both channel timestamp tuples and complete
scan counts with package/image identity.
Do not archive Agent Folders, credentials or raw native transcripts; follow
the [contained evidence boundary](../docker/README.md#guided-setup-native-pair).

Test 32 measures strict/open thread-selected real-agent deliveries alongside its DM series, including concurrent shared-state writes and delayed/hung name lookups. Test 40 follows the maintained joint downgrade procedure using CSCB 0.18.0 and shared historical AD 0.18.8 assets, separate AD stores, guarded historical start and candidate/store restoration before current restart, retaining saved queue/hold evidence, shim-log continuity and preserved Thread Memory files.


Busy Send timing coverage (`b.p22`): Test 72 explicitly sets `after_turn` on its Busy Send Bot and retains that mode through fresh launches, resumes and reconnects. Default real fault lanes 32/33/35/36/37/104 and the covered regressions match `send_mode=steer_turn`; direct AD custody setup/control fixtures still explicitly select `wait_turn`. The shim matches each literal requested mode, including equals-form flags.

Heavy Test 101 runs two isolated contained timing legs under its existing selector. One starts with no timing key (`next_step`); the other starts with `after_turn`. Each uses four separate foreground tool calls, requires the exact accepted message at the next step before any turn end for `next_step`, and after the tool turn ends for `after_turn`. It confirms the opposite choice before kill/recovery, then proves the resumed same Conversation uses that choice in another multi-step turn. All existing receipt audits and strict refusal/permission/recovery proofs remain. The native receipt parser fails closed on any unmeasured PostToolBatch transcript representation; a supported measured fixture is required before that runtime can qualify. A qualifying run must prove both timing legs and their same-Conversation recovery checks; retain the code commit, package identity, Claude Code versions, each invocation's verdict and evidence location with the gate records. Keep run status on tickets; this evidence does not replace the separate Published-client FULL gate.

Select it with `bun scripts/sched-lanes/sched-lanes.ts <full-commit-sha> --output <new-dir> --claude-versions 2.1.280,2.1.296 --heavy-scripts test-101-fmk-real-busy.sh`. This selects all three trials per version and both internal timing legs; the resulting SELECTIVE verdict is not a full release gate.

The launched-timing snapshot is best effort. Corrupt/unreadable records and failed writes never prevent Launch or delivery; an affected persona uses its confirmed applied timing while record access is retried. Unit coverage includes once-per-persona failure/recovery logs, healthy siblings and read-only Final/delivery-switched reconciliation without any timing lookup. Test 101 passes its independently chosen launched mode explicitly into both permission-hold commands (`steer_turn` for next_step, `wait_turn` for after_turn); their exact custody, confirmation, repeat and no-intake-before-Allow checks run for both modes.
