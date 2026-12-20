---
name: ci
description: Run the CSCB integration scripts in parallel docker shards. Launches the host runner detached, polls it with the verdict reader, and relays the reader's report and exit code (0 for a full PASS).
user-invocable: true
allowed-tools: [Bash]
---

# /ci

This suite never connects to Slack. The live Slack acceptance run against the
test workspace is `/ci-live` (`.claude/skills/ci-live/SKILL.md`).

`/ci` runs the selected integration scripts in up to 6 capped, isolated docker
shards. With no SCRIPT arguments, it uses the
[implicit local full selection](../../../tests/README.md#selective-runs),
which includes Test 41 and excludes only `test-78-fmk-real-codex-bot.sh`.
Discovery/image checks and transitive prerequisite validation still cover Test 78.

The host runner, `scripts/ci-run.ts`, does all the work. The verdict reader,
`scripts/ci-verdict.ts`, decides the outcome. This
skill only launches the runner, polls it, stops it if it outlives its
deadline, and relays the reader's report; it holds no verdict mapping of its
own.

Run every command below from the worktree root, the directory that holds
`scripts/ci-run.ts`.

## Interface

```text
/ci [--keep-going] [--shards N] [--shard-timeout MINUTES] [--ad-candidate-dist PATH] [--inject FAULT]... [SCRIPT]...
```

| Argument | Meaning |
|---|---|
| `--keep-going` | Continue independent scripts after verified cleanup, retaining every failure. Default: fail-fast within each shard |
| `--shards N` | Run exactly the effective N shards (see [How N is chosen](#how-n-is-chosen)), or be refused. N is a whole number from 1 to 6 |
| `--shard-timeout MINUTES` | Every shard's wall-time limit, in place of the computed one. A whole number from 1 to 720 |
| `--inject FAULT` | Turn on one fault (see [Fault injection](#fault-injection)). May be repeated; an identical fault given twice counts once |
| `--ad-candidate-dist PATH` | Overlay a local AD binary/client dist in the disposable test image. Absolute directory path; off by default; may appear once. Always a non-gate result, even without SCRIPT selections. See below |
| `SCRIPT` | Select a script: its number form `test-<n>` or its whole file name, such as `test-3` or `test-3-cozempic-restart.sh`. Any SCRIPT makes the run selective |

Argument rules:

- Arguments may come in any order, options and SCRIPT names mixed. The order
  changes nothing but the order of faults in the `INJECTED (<faults>)` wrapper.
- Except `--keep-going`, each option takes the next argument as its value (`--shards 3`).
  `--shards=3`, an option given last with no value, an unknown option and any
  other argument beginning `-` are bad arguments.
- A whole number is decimal digits with no sign, no decimal point and no
  leading zero.
- `--keep-going`, `--shards` and `--shard-timeout` may each appear once. A second appearance
  is a bad argument, even with the same value.
- A number form matches only the script with exactly that number, so `test-2`
  never matches `test-20`. A script named more than once, in either form,
  runs once.
- Run options come only from these arguments. No environment variable or
  file sets one.

For an authorized full check on this shared development box, use the
[scheduler lanes kit](../../../docker/README.md#the-scheduler-lanes-lane-2b-and-the-heavy-run)
and its separate Collab1 operator entry as described under
[Authorized integration evidence across two lanes](#authorized-integration-evidence-across-two-lanes).
The ordinary `/ci` runner remains the local reference on gmahoney-test2.

### Testing a candidate agent-director dist

Use `/ci --ad-candidate-dist '/absolute/path/to/dist' test-68` for the
synthetic dual-path scenario, or omit SCRIPT to exercise the implicit local selection against
the overlay. The ordinary `/ci` image and package dependency pins are unchanged.
Candidate runs use the existing SELECTIVE verdict/exit-code rules (PASS exits
3), including without SCRIPT arguments; they never replace the default full gate.

Supply a trusted Linux amd64 dist directory containing regular files:

- `agent-director`: the candidate binary with a real release or prerelease
  version stamp and nonempty commit (`0.0.0-dev` is refused);
- `client.tgz`: its matching npm-format client tarball, with `package/` at
  the archive root, package name `agent-director`, and its real version;
- optional `agent-director-admin` and `install.sh`: matching operator and
  installer artifacts. If absent, the base image's versions are retained;
  supply them when the candidate needs changed install/migration behavior.

AD 0.19.0 and later installers create versioned entry links. The harness
re-shim validates those links, copies the resolved runtime/admin bytes to
regular `.real` files and replaces only the entry with its logging shim;
the version store, `current` and layout metadata stay intact. Test 0's
`versioned_reshim` leg exercises this shape on both base and candidate images.

The runner passes the directory as BuildKit's read-only `ad-candidate` named
context to `docker/Dockerfile.test.candidate`. It runs no candidate on the
host. The image records runtime version, commit, binary/admin/installer and
client-tarball SHA-256 values in `/opt/agent-director/client/release.json`.
Test 1 unpacks the client privately under CSCB's own `node_modules`, so its
imports resolve the exact local tarball. Candidate checks retain content,
native error exports, binary identity, client minimum-binary floor and
Client.create checks; only the shipped dependency-pin equality
check is inapplicable to this explicit overlay. CSCB's own runtime floor still
runs. No npm prerelease publication, host install or package/lockfile edit is
needed. Ordinary image prerequisites still apply if the base is missing.

Test 68 proves actual legacy transport when the runtime omits `busy_send`,
and shim-driven `not_covered` / safe `agent_not_covered` fallback on an
uncovered launch. With a truly covered candidate launch those legacy legs
are omitted explicitly: changing `get` cannot turn its real native transport
into a legacy one. Held/lookup/final/unknown cases inject synthetic custody
facts into the packed executor with an explicit fixture transport to exercise
controlled custody outcomes independently of native Claude delivery. The stub
has no native FileChanged/asyncRewake route; this is not proof of E2's client serializer,
native Claude delivery, actual turn start, or E6 conditional pause. Run the
real Claude scenarios against the supplied E2 pair for that evidence;
covered reconnect uses conditional pause and resume with the supported client and agent-director 0.19.0 or later, subject to fresh coverage and readiness checks.

Cheap standalone controls, requiring no Docker or native agent:
`bun tests/integration/fixtures/busy-send-controls.ts` and
`bun tests/integration/fixtures/ci-candidate-controls.ts`.

Run kinds:

- `/ci` with no arguments is the default local full run: the selection above, as many
  shards as admission allows up to 6, default limits, no faults. It is what
  `/publish` and `/publish-prepare` run.
- A full run (no SCRIPT or candidate overlay) without `--inject` is gate-eligible, with or without
  `--keep-going`, `--shards` or `--shard-timeout`, whatever N admission picks.
  Keep-going passes only with zero failures, complete coverage from both
  tracks, and all integrity and cleanup checks passing.
- A selective run (any SCRIPT) or an injected run (any `--inject`) is never a
  gate result.
- A candidate-dist run is always reported as selective and is never a gate
  result, including with no SCRIPT arguments.

### Authorized integration evidence across two lanes

When the caller explicitly authorizes complete integration evidence across
two lanes, follow the [two-lane integration procedure](../../../tests/README.md#two-lane-integration-procedure).
Recheck the current script listing and runner driver classification, then
resolve transitive prerequisites before launching:

- **Scheduler:** ordinary no-model lane 1, native Claude/package-install lane
  2a keep their separate jobs. Leads run scheduler bursts only through
  `sched-lanes` (the AD gate kit for AD release gates): one exclusive 5-CPU
  batch, test-1 then 17 bursts ascending and test-31 last, plus three heavy
  Claude jobs. No ad hoc/shared burst submissions or separate ACK job;
  retain the committed caps and 3,000 ms ACK limit.

  Both kits wait for the bot's other live exclusive jobs before submitting an
  exclusive batch, including queued, building and unknown states, while
  ordinary work keeps moving. If the scheduler list is unavailable or invalid,
  continue with the same options and `--resume` once it recovers; already
  submitted jobs are preserved.

  On `Evidence collection failed`, keep the job's evidence private. If an
  incoming or retained name or file is unsafe, collection stops before
  replacing prior evidence. A later result parse failure can leave a checked
  log on disk without returning it as evidence.
- **Collab1** runs test-41 and test-78 in separate, successive shards on
  gmahoney-test2, using its own login and configured `gpt-6.1-sol` model.
  Only a verified lane PASS and clean scans allow the 15 heavy Codex trials
  to start. The remote runner scans the export locally with all observed
  token values. The main driver never uses SSH. It checks both gate logs
  and every trial against their verified images and login proofs.
  Missing, failed or inconsistent evidence fails the combined verdict.

  Follow the [keyless operator environment contract](../../../docker/README.md#commands-and-evidence),
  including Claude/OpenAI-family and exact `GH_TOKEN` refusals. Never forward
  credentials. Each host uses its own login, including for recovery.

Every workload must appear in exactly one lane; test-1 is mandatory bootstrap
repeated in every shard/invocation. If prerequisite closure crosses lanes,
resolve the execution plan before running. Retain each run's script list,
commit, diagnostic state, verdict and evidence for the caller to judge
complete combined coverage under its recorded authorization.

Use existing SCRIPT arguments and the launch/wait/report procedure below.
Every such invocation stays `SELECTIVE`, including a whole lane or an explicit
whole-list selection: PASS has reader exit **3**, no default-full success line
and no valid cap-source claim. No individual selection suffices for the
integration gate; the combined gate requires Test 78 operator evidence in
addition to the implicit local population.

### Optional diagnostics

This skill never sets or defaults `CSCB_TEST_DIAGNOSTICS`; leave it unset for
gate measurements. Only literal value `1` enables optional diagnostics.
When deliberately supplied in the caller's environment, the runner forwards
the defined value unchanged, including empty, through bare
`--env CSCB_TEST_DIAGNOSTICS`; absence adds no option or default. Required
measurement records and numerical verdicts stay enabled. See
[optional test diagnostics](../../../tests/README.md#optional-test-diagnostics)
for disabled behavior and the limited profiling scope.

## Outcomes and exit codes

Only the verdict reader judges the run. This table lists its outcomes in
order of precedence. The skill handles the last row if the reader itself fails.

| Outcome | Exit | Report |
|---|---|---|
| Not runnable | 2 | `NOT RUN: <reason>`, then its detail lines. No verdict is written |
| Runner died, or verdict missing or invalid | 1 | Report only `test runner did not write a valid verdict.txt` because an interrupted run's log may contain unverified credentials. |
| Any run with `--inject` | 4 | `INJECTED (not a gate result): <verdict line>`, then `results: <run dir>` |
| Selective PASS | 3 | `SELECTIVE (not a gate result): PASS: <scripts>`, then the timing summary |
| Selective FAIL | 1 | `SELECTIVE (not a gate result): <FAIL line>`, then `results: <run dir>` |
| Full `PASS` with missing, stale or mismatched Test 41 evidence | 1 | `FAIL: full PASS lacks matching verified Test 41 results`, then `results: <run dir>`. The reader keeps the run directory. |
| Verified full PASS | 0 | `✓ Integration tests passed.`, then the timing summary |
| Full FAIL | 1 | `<verdict line>`, then `results: <run dir>` |
| Verdict reader failed (the skill's own) | 1 | One of the two `verdict reader failed:` lines in [Unknown exits](#unknown-exits). No verdict is read |

- `<verdict line>` is the first line of the run's `verdict.txt`, wrapper
  included. `<FAIL line>` is a selective verdict line without its leading
  `SELECTIVE (<scripts>): `.
- `<scripts>` is the run's scripts as number forms in canonical order,
  separated by single spaces, test-1 included.
- A selective or injected invocation never gets `✓ Integration tests passed.`.
- Only exit 0 with `✓ Integration tests passed.` is a gate PASS.
- If the timing summary is unreadable for a verified full PASS or a selective
  PASS, the reader keeps the exit code and run directory. It prints the PASS
  line followed by `timing summary could not be read from <run dir>/results.json`.

Run-level stops and image build failures are FAIL lines like any other. They
appear inside the `SELECTIVE` prefix or the `INJECTED` wrapper where those
apply:

| Line | Cause |
|---|---|
| `FAIL: interrupted: <signal>` | The runner got `SIGINT`, `SIGTERM` or `SIGHUP` (see [Cancelling a run](#cancelling-a-run)) |
| `FAIL: run deadline: <phase> still running at the <m> min deadline` | The run passed its deadline; phase is `build`, `shards` or `merge`, and m is the deadline's minutes from the runner's start |
| `FAIL: memory watchdog: pod non-reclaimable memory <x> GiB reached the <y> GiB stop line (<ceiling source>; <per-shard detail>; reclaimable page cache excluded)` | The pod non-reclaimable memory reached the stop line (see [Admission](#admission)) |
| `FAIL: image build: base image build failed (exit <code>)` | `scripts/ci-base-build.sh` failed (see [The base image](#the-base-image)) |
| `FAIL: image build: test image build failed (exit <code>)` | The run's test image build failed; its output is in `runner.log` |
| `FAIL: ci-run: internal error: <error>` | The runner met an error of its own after the run started. The run directory and `runner.log` are kept; report it as a runner bug |

Every other verdict line (script lines, shard end lines, out-of-memory lines,
integrity failures) and which one wins are in
[`tests/README.md`'s Verdict file format](../../../tests/README.md#verdict-file-format).

## Procedure

Keep the original argument list separately with the printed RUN_ID and PID
for recovery. Carry them literally between Bash calls because variables expire.
The runner and every reader call inherit the same `CI_ANTHROPIC_*`
environment directly; see [Credentials](#credentials). No host remapping is needed.

### 1. Launch

Make the RUN_ID, then launch the runner detached, in one Bash call. Put each
`/ci` argument in place of `<the /ci arguments>` as its own single-quoted
word, unchanged and in the order given; with no arguments, put nothing there.

```bash
RUN_ID="$(date -u +%Y%m%dt%H%M%Sz)-$(LC_ALL=C tr -dc 'a-z0-9' </dev/urandom | head -c 8)"
TMP_ROOT="${TMPDIR:-/tmp}"
IFS= read -r -d '' TMP_ROOT < <(realpath -ePz -- "$TMP_ROOT") || exit 1
test -d "$TMP_ROOT" || exit 1
RUN_DIR="${TMP_ROOT%/}/cscb-ci-${RUN_ID}"
set +m
setsid bun scripts/ci-run.ts "${RUN_ID}" <the /ci arguments> </dev/null >/dev/null 2>&1 &
RUNNER_PID=$!
echo "RUN_ID: ${RUN_ID}"
echo "runner PID: ${RUNNER_PID:--}"
echo "run directory: ${RUN_DIR}"
```

- **The RUN_ID** is `<YYYYMMDD>t<HHMMSS>z-<suffix>`: the UTC date and time at
  launch, then 8 random lowercase letters or digits.
- **The run directory** is `cscb-ci-<RUN_ID>` under the physical path of
  `${TMPDIR:-/tmp}`. Keep that parent stable through reporting. The launch,
  runner and reader resolve links before `..` because collapsing `link/..`
  first can select a different directory.
- **Detached.** `setsid` puts the runner in its own session, and its standard
  input, output and error are on none of the Bash call's streams, so the call
  returns at once. Ending the calling session sends the runner no signal.
- **The PID.** The printed PID is the runner process's own, never a
  wrapper's or a shell's. The Bash tool's shell runs with job control on,
  which makes a background job its own process-group leader, and `setsid`
  forks when started as one, so `$!` would name a parent that exits at once.
  `set +m` turns job control off for this call, so the background `setsid` is
  no process-group leader and execs `bun` in place without forking. When the launch yields no PID, the launch prints `-`
  in its place; use `-` wherever `<PID>` appears below. The reader always
  prefers the PID the runner records in its status file.
- The reader reports refusals because the detached runner prints nothing
  on the terminal.

### 2. Poll

Run one wait per Bash call, substituting the printed RUN_ID and PID:

```sh
bun scripts/ci-verdict.ts wait <RUN_ID> <PID>; echo "wait exit: $?"
```

Act on its exit code:

| Wait exit | Next step |
|---|---|
| 0 | Run the wait again |
| 10, 11 or 12 | The grace is `none`; go to step 4 |
| 13 | Go to step 3 |
| any other, or no exit code | An unknown exit (see [Unknown exits](#unknown-exits)) |

The wait verb, not the skill, applies the run's deadline and the 10 min of
grace. The skill keeps no clock or deadline count across calls.

### 3. Stop at grace expiry

Only after a wait exit of 13, run:

```sh
bun scripts/ci-verdict.ts stop <RUN_ID> <PID>; echo "stop exit: $?"
```

Take the grace from the stop line's `grace <grace>`: `none` after exit 0,
`term:<m>` after 20, `kill:<m>` after 21. Then go to step 4. An exit other
than 0, 20 or 21 is an unknown stop exit (see [Unknown exits](#unknown-exits)).

A runner killed this way is a dead runner, so the next `/ci` run's sweep
removes its containers, reservation and tags.

### 4. Report

Run the report once with the grace from step 2 or 3 and the original
arguments, each single-quoted. Filter the reader's output in Bash so an
interrupted run's unverified log stays out of the conversation.

```bash
{
  bun scripts/ci-verdict.ts report <RUN_ID> <PID> <grace> <the /ci arguments>; echo "report exit: $?"
} | awk '
  NR == 1 { died = /^test runner did not write a valid / }
  NR == 1 || !died { print }
  died { last = $0 }
  END { if (died && last ~ /^report exit: [0-9]+$/) print last }
'
```

Relay the filtered report unchanged up to the added `report exit:` line.
Relay any [cleanup warning](#cleanup-and-retention) from standard error too.
Return the reader's exit code shown there.

### Unknown exits

- **Wait.** An unknown exit is a wait exit other than 0, 10, 11, 12 and 13,
  or a wait call that the Bash tool stopped or moved to the background before
  the verb exited. After one, run the wait again; the verb holds no state, so
  this is safe. After 3 unknown exits in a row, stop polling, run neither the
  stop nor the report, and end `/ci` with exit code 1 and this one line:

  ```text
  verdict reader failed: wait exited <code> 3 times in a row; runner <PID> may still be running; finish the run as "Finishing a run by hand" says
  ```

- **Stop.** An unknown stop exit is a stop exit other than 0, 20 and 21, or a
  stop call that the Bash tool stopped or moved to the background before the
  verb exited. After one, run the stop again; it signals only a live `/ci`
  runner with this RUN_ID. Make at most 3 stop calls in all, and take the
  grace from the first known exit. When all 3 exits are unknown, run no
  report, and end `/ci` with exit code 1 and this one line:

  ```text
  verdict reader failed: stop exited <code> 3 times in a row; runner <PID> may still be running; finish the run as "Finishing a run by hand" says
  ```

In both lines, `<code>` is the last exit code (`none` for a call that gave
none) and `<PID>` is the printed runner PID or `-`. Neither case ever gives
the runner-died report, and the skill sends the runner no further signal.

### No timeout, no sleep

No Bash call in this procedure sets a `timeout` parameter, runs `sleep` or
uses the Bash tool's background mode; the launch's own `&` detaches only the
runner, and the call itself returns at once. Each call ends well within the
Bash tool's 120 s default timeout:

- the launch and the report return within seconds;
- a wait returns within 90 s plus its start-up;
- a stop returns within 30 s plus its start-up.

None comes near the Bash tool's 10 min limit. The wait's 90 s bound assumes
that default timeout of 120 s, which holds while `BASH_DEFAULT_TIMEOUT_MS` is
unset. A lower default ends waits early; each such call counts as an unknown
exit, so polling fails visibly and never gives a wrong outcome.

### What polling costs

Each wait is one Bash call, and so one model turn of the calling session,
`/publish` and `/publish-prepare` included. That cost is accepted.

A run of m minutes takes about m × 60 ÷ 90 wait calls, plus one per
phase change (at most two), besides launch, report and, after grace,
stop. Use the reader's actual deadline; the dedicated Codex shard and
its login wait change the full-run estimate. A mixed full run cannot
use `--shards 1`.

## The verdict reader's verbs

```text
bun scripts/ci-verdict.ts report <RUN_ID> <PID> <grace> [<the /ci arguments>]
bun scripts/ci-verdict.ts wait <RUN_ID> <PID>
bun scripts/ci-verdict.ts stop <RUN_ID> <PID>
```

- `<PID>` is the runner PID the launch printed, or `-` when it printed none.
  For every verb, the runner's PID is the status file's `pid` when that file
  can be read, else `<PID>` when it is a number, else there is none.
- `<grace>` says what the skill did at grace expiry: `none`; `term:<m>`,
  SIGTERM only; or `kill:<m>`, SIGTERM then SIGKILL. m is the deadline's
  minutes, as the stop line names it.
- Malformed reader arguments exit 64 with one `usage: ` line on standard
  error, and nothing is read or changed. The skill counts a wait or stop
  exit of 64 as unknown.

**`report`** prints the outcome (see
[Outcomes and exit codes](#outcomes-and-exit-codes)) and exits with its code:
0, 1, 2, 3 or 4. After it, the skill relays the report and ends.

**`wait`** waits at most 90 s for the run to move on, checking every 1 s. It
counts the deadline itself: the status file's deadline, or, while no status
file can be read, the RUN_ID's time plus 90 min. The grace ends 10 min after
the deadline. It returns at the first check at which a state holds, in this
order:

| State | Exit | When | The skill then |
|---|---|---|---|
| `verdict` | 10 | `verdict.txt` exists | runs the report with grace `none` |
| `refused` | 11 | the status file records a refusal | runs the report with grace `none` |
| `gone` | 12 | the runner is gone | runs the report with grace `none` |
| `grace` | 13 | the grace has ended and the runner is alive | runs the stop |
| `running` | 0 | the phase changed since its first check, or the 90 s bound is reached | runs the wait again |

Before it exits it prints one line:

```text
wait: <state> phase=<phase> pid=<pid> runner=<alive|gone> deadline=<UTC time> minutes=<m> grace-ends=<UTC time>
```

phase is the status file's phase (`build`, `shards`, `merge` or `refused`), or
`none` while no status file can be read; pid is the runner's PID or `-`; m is
the deadline's minutes from the runner's start (90 while no status file can
be read).

**`stop`** sends nothing unless the runner is alive. When it is, it sends
SIGTERM, and SIGKILL when the runner is still alive 30 s later. It signals the
PID only, never a process group. It prints one line, `stop: <what it did>;
grace <grace>`:

| What it did | Exit | `<grace>` |
|---|---|---|
| `runner <pid> not alive, no signal sent` | 0 | `none` |
| `sent SIGTERM to runner <pid>` | 20 | `term:<m>` |
| `sent SIGTERM to runner <pid>, then SIGKILL after 30 s` | 21 | `kill:<m>` |

pid is the runner's PID, or `-` when there is none. m is the deadline's
minutes as the wait line prints them: the status file's `deadline.minutes`
(138, say, for a 6-shard run with the current table), or 90 while no status file can be
read.

After any of these, the skill runs the report with that grace. Neither `wait`
nor `stop` writes, renames or removes anything.

## Finishing a run by hand

Use this when the launching session ended, or its polling stopped (a
`verdict reader failed:` line, say). It finishes the run exactly as the skill
would. Run each step from the worktree:

1. Run `bun scripts/ci-verdict.ts wait <RUN_ID> <PID>`, with the printed
   runner PID or `-`, until it exits 10, 11, 12 or 13. Run it again after an
   exit of 0 or an unknown exit.
2. When it exited 13, run `bun scripts/ci-verdict.ts stop <RUN_ID> <PID>`.
   Run it again after an unknown exit.
3. If you lost the original arguments, stop because unverified logs cannot
   supply safe arguments. Otherwise use [Report](#4-report) to filter
   `bun scripts/ci-verdict.ts report <RUN_ID> <PID> <grace> <the /ci arguments>`
   with the grace the stop line names or `none` when no stop ran.

The RUN_ID is the run directory's name without `cscb-ci-`. When the PID was
lost, use `-`: the reader takes the PID from the run's status file.

## Cancelling a run

Signal the printed runner PID (when the launch printed `-`, the `pid` in the
run directory's `status.json`):

```sh
kill -TERM <PID>
```

The runner traps `SIGINT`, `SIGTERM` and `SIGHUP`, stops its shards, runs its
checks and cleanup, and writes `FAIL: interrupted: <signal>`, such as
`FAIL: interrupted: SIGTERM`. A selective run carries it inside its
`SELECTIVE` prefix and an injected run inside its `INJECTED` wrapper. The
polling session then gets wait exit 10 and reports it; otherwise finish the
run by hand. Signal the runner's PID only: never its process group or a
shard container.

## The parallel run

- **Independent tracks.** Track A contains ordinary scripts and takes no
  Codex login lease. Track B contains only login-bearing scripts (test-41,
  plus test-78 when explicitly selected), each with test-1 in its dedicated shard.

  After shared packing, admission and image preparation, A starts while B
  waits for login. B runs serially, checking retirement, the host login
  and scans between shards. It can release the lease while A continues.
  Neither track alone is a full gate.
- **Shards.** Up to 6 containers run at once from one image pinned by ID.
  Each starts with test-1. A dedicated shard adds only its Codex script.
  Ordinary shards follow canonical order, test-2 through test-4 first,
  then ascending script number.
- **Scheduling units.** test-1 is in no unit. Other scripts form units
  joined by their `# ci-requires:` lines; an unlinked script is its own
  unit. A unit goes whole into one shard. A Codex login script must be
  its own unit with no prerequisites beyond test-1.
- **Balance.** Ordinary units are placed longest first into the ordinary
  shard with the smallest expected total, using `tests/ci-durations.tsv`
  (2400 s for a script with no entry). Dedicated Codex units occupy the
  remaining shards. The same tree, table, selection and N give the same
  assignment.
- **Limits.** Each shard's wall-time limit is 2 × its expected total +
  15 min, at least 30 min, from its container's start.
  `--shard-timeout MINUTES` sets every shard's limit instead.
- **Deadline.** Before scheduling, the run allows 30 min for builds,
  plus 60 min when the base image is missing and the separate Codex
  login-admission wait. Once scheduled it also allows the largest shard
  limit plus 15 min. Codex runs initially reserve the full 30-minute
  login-wait allowance; after login admission it becomes the actual
  elapsed wait. Use the deadline the reader reports.
- **Failures.** By default each shard stops at its first failing script.
  Other shards continue unless a safety check blocks them. With
  `--keep-going`, independent scripts continue only after verified process
  cleanup. Failed or skipped prerequisites block dependents. Every script
  depends on test-1. Skips record `fail-fast`, `dependency:<file name>` or
  `unsafe-cleanup`. No failure is retried or waived. A permitted one-shard
  selection keeps serial order. A mixed full run cannot use `--shards 1`.
- **Measurement guard.** Packing, builds and ordinary scripts share the
  account's `performance.lock`. Test-31 and test-32 each clear the baseline
  daemon and verify cleanup before taking it exclusively. Participating
  runs still enforce admission, deadlines and the 20-sample 2 s/10 s p95 limits.
- **Final cleanup.** Uncertain final cleanup emits no `done`, even if all
  script END records passed. The container retains its performance lock
  until the host retires it at the existing shard limit or run stop.
  The reader reports failure even if the runner must withhold the Docker
  log containing `FAIL: runner.sh: unsafe-cleanup`.

Detail: [`tests/README.md`'s Script names, prerequisites and canonical order](../../../tests/README.md#script-names-prerequisites-and-canonical-order),
[The duration table](../../../tests/README.md#the-duration-table) and
[`docker/README.md`'s /ci: the sharded run](../../../docker/README.md#ci-the-sharded-run).

## How N is chosen

- The requested N is `--shards`, otherwise 6. The effective N is the
  smaller of requested N and the number of scheduling units, at least 1.
  `/ci test-1` therefore runs one shard.
- Each Codex login script needs one dedicated shard. If ordinary units
  are selected too, they need at least one additional shard. Either gate
  alone may use one shard; both require two dedicated shards, or at least
  three shards when ordinary work is also selected.

  The implicit local full selection needs at least two shards. A lower
  `--shards` value than the selection's isolation minimum is refused before admission.
- With neither `--shards` nor `--inject`, admission chooses the largest
  fitting N down to that isolation minimum, rather than always down to
  1. It refuses if the minimum cannot fit. This choice does not change
  gate eligibility. With `--shards` or any `--inject`, it takes exactly
  the effective N or refuses.

The timing summary and the run's summary start with the shard-count line,
`shards: <n> of <r>`, n being the run's N and r the requested N. When n is
less than r, the reasons follow in brackets, separated by a comma and a
space: `<u> scheduling unit(s)`, `memory: <f> GiB free under the <C> GiB ceiling`
and `cpu: <h> of 12 CI CPUs in use`. For example:

```text
shards: 6 of 6
shards: 2 of 4 (2 scheduling unit(s))
shards: 5 of 6 (memory: 11.1 GiB free under the 54.4 GiB ceiling)
shards: 0 of 6 (ended before admission)
```

## Selective mode

Any SCRIPT argument makes the run selective. The run's scripts are the
selected scripts, their declared prerequisites (added transitively) and
test-1, in canonical order. `/ci test-3` runs test-1, test-2 and test-3 in one
shard.

- Every script's `# ci-requires:` line is still checked, not only the run's.
- The verdict is `SELECTIVE (<scripts>): PASS` or
  `SELECTIVE (<scripts>): <FAIL line>`.
- A selective PASS reports `SELECTIVE (not a gate result): PASS: <scripts>`
  and exits 3; a selective FAIL exits 1. A selective run is never a gate
  result, and it has no cap line.

Detail: [`tests/README.md`'s Selective runs](../../../tests/README.md#selective-runs).

## Fault injection

`--inject FAULT` makes a run fail on purpose, to prove the runner catches it.
A fault's `<script>` is a number form or a file name, shown in its number
form; k and j are shard numbers.

| Fault | What it does |
|---|---|
| `fail:<script>` | The script is not run and is recorded failed with `FAIL: <file name>: injected failure` |
| `timeout:<script>` | When the script is first seen in progress, its shard is stopped as at its wall-time limit |
| `leak:<k>,<j>` | Shard j also gets shard k's subdirectory, read-only, at `/leak-shard-<k>` |
| `image-drift:<k>` | Shard k starts from a drift image: the pinned image plus a label, so another image ID |
| `kill:<k>` | When a script is first seen in progress in shard k, the shard's container is killed |
| `retag` | Once every shard's start was tried, the run's `-test` tag moves to a retag image |

- An injected run's verdict is `INJECTED (<faults>): ` followed by the line it
  would otherwise write. The report is
  `INJECTED (not a gate result): <verdict line>`, exit 4, whatever the line.
- A fault that never fires fails the run with
  `FAIL: integrity: fault-fired: <fault> did not fire (<why>)`.
- Bad arguments: an unknown fault name, a malformed fault, `leak:<k>,<k>`, and
  `fail:` and `timeout:` naming the same script.
- Not runnable: a `fail:` or `timeout:` naming a script that does not exist
  or is not one of the run's scripts; a `leak`, `image-drift` or `kill` shard
  number outside 1 to the effective N.
- Gate runs never inject: `/ci` with no arguments activates no fault, and no
  environment variable or file turns one on.

Detail: [`tests/README.md`'s Fault injection](../../../tests/README.md#fault-injection).

## Admission

A run is admitted under one admission lock that every worktree and session
of the account shares. Under it the runner sweeps dead runs' leftovers, reads
the host and fits the run. Every figure below is a runner constant.

| Figure | Value |
|---|---|
| CPUs | 2 per shard for the server (`CPUS_PER_SHARD`); test-44 and every strict/open membership-load group use the burst load driver (see the [suite inventory](../../../tests/README.md#layout)). A shard holding any of them adds `DRIVER_CPUS=2` once, with the driver in its separate 0.9-CPU group and 1.1 CPU of headroom; it needs `--init`, `--security-opt writable-cgroups=true` and `--cgroupns private`. Before scheduling, admission reserves `2*N + 2*min(N, selected burst-script count)` CPUs. The complete split population needs 12 CPUs for 3 shards; selective limits depend on their selected population. All live `/ci` runs together hold at most 12 CI CPUs |
| Memory per shard | Ordinary cap: 2 GiB. Each dedicated Codex shard adds 2 GiB (currently 4 GiB), for both memory and memory-swap |
| Admission margin | 1 GiB |
| Ceiling C | 85% of the pod memory limit (54.4 GiB on the 64 GiB pod); while a `/ci-live` run is active, the lower of that and 40 GiB, `/ci-live`'s non-reclaimable memory stop line |
| Memory fit | pod non-reclaimable memory U + other runs' commitments + N × the ordinary cap + 2 GiB per Codex shard + 1 GiB margin ≤ C |
| Stop line | C less 0.5 GiB (53.9 GiB, or 39.5 GiB while `/ci-live` runs). The memory watchdog checks U every 30 s and stops the run there |
| Disk line | 85%: (used + 1 GiB) ÷ (used + available) must stay under it on the volume holding the run directory |
| U | The larger of `anon + shmem` and `active_anon + inactive_anon + unevictable` from the pod's `memory.stat`; reclaimable file cache is excluded, locked pages accounted without double-counting |

Missing or malformed required memory counters refuse admission. The working
set remains diagnostic in readings and results; high reclaimable page cache
alone does not block admission or stop the run. The sysadmin monitor's
working-set reading can differ from U.

An active `/ci-live` run counts 13 GiB. Each other live `/ci` run counts its reserved memory, including the
additional 2 GiB for each Codex shard, less what its shards use now. Docker's storage on
`/var/lib/docker` is not checked. The disk gate uses actual allocated blocks
plus the 1 GiB allowance, after packing the tarball under the run directory's
`package` directory. It does not discount temporary usage, and there is no
disk watchdog.

The Codex shard still counts as one shard and reserves 2 CPUs. Its
extra memory is included both when choosing N and when writing the
reservation; reducing ordinary shards does not remove that extra cost.
The full reservation stays held while Track B waits and after either track
finishes; early login release does not release or overbook reserved capacity.

Detail: [`docker/README.md`'s Admission: memory, disk and CPU](../../../docker/README.md#admission-memory-disk-and-cpu),
[The admission lock, reservations and the sweep](../../../docker/README.md#the-admission-lock-reservations-and-the-sweep)
and [Burst-driver shards](../../../docker/README.md#burst-driver-shards).

## Refusals and what to do

A refused run is not runnable: exit 2, `NOT RUN: <reason>`, then its
detail lines. The runner validates arguments, scripts, isolation shard
count and applicable credentials first, then performs Docker/build/admission
checks and image read-back. Track B acquires and validates its login/model,
checks for surviving containers and verifies the image's `testuser` UID
and Codex install before starting its shards. Track A can already be running,
so a Track B admission error fails the run. Relay the reader's actual
outcome, including any postcheck or cleanup failure.

| Refusal | What to do |
|---|---|
| A bad argument, such as `NOT RUN: --shards 7 is out of range: N must be a whole number from 1 to 6` | Fix the arguments as the reason says, then re-run |
| A script file not named `test-<n>-<slug>.sh` (such as `test-5.sh` or `test-x-y.sh`), or a `test-*.sh` entry that is not a regular file | Rename or remove the named entry in `tests/integration` |
| Two scripts with one number | Renumber one of the named files |
| test-1 is missing | Restore `tests/integration`'s test-1 script |
| `NOT RUN: A full gate requires test-41-fmk-real-codex.sh` (exit 2) | Restore the canonical Test 41 script in `tests/integration` before retrying |
| A SCRIPT that matches no script | Use an existing number form or file name |
| A `# ci-requires:` refusal: an unknown name, a line naming no script, a cycle, a prerequisite that sorts after its dependent, a second line, or a line outside the header comment block | Fix the named script's header as [`tests/README.md`](../../../tests/README.md#script-names-prerequisites-and-canonical-order) says |
| A fault refusal: an unknown or out-of-run script, or a shard number outside 1 to the effective N | Name a script of the run, or a shard from 1 to the effective N |
| A missing or bad credential | See [Credentials](#credentials) |
| `NOT RUN: Codex login isolation requires at least <n> shards; requested --shards <r>` | Use at least the printed minimum, or choose a smaller script selection. A mixed ordinary/Codex run needs at least 2 shards on the current tree |
| `Codex login scripts must have no prerequisites beyond test-1` | Correct the Codex script's prerequisite unit; do not combine another script with its login-bearing shard |
| `Codex login home must be separate from all build inputs.` | Keep checkout, contexts, staging and output separate from the login home. Even ordinary builds check metadata before packing and refuse overlap, aliases into inputs and linked or nonregular login files |
| A missing or invalid Codex model or config-key projection | Relay the reason to the Operator for host setup. Never edit the host config |
| Missing login, `Codex login verification failed` or uncertain refresh | Relay `codex login --device-auth` for the Operator alone to run on that host after cleanup. Never sign in, launch Codex on the host or ask for a token |
| `Could not take the Codex login lock` or `Another run holds the Codex login; lock stayed busy for 30 minutes` | Check lock access and wait for the holder to retire its container and release the lease. Never delete the lock. |
| `An earlier Codex login container remains; retire it before starting another run` or `Could not verify retirement of Codex login containers; admission refused` | Resolve the prior run's cleanup or the failed Docker check first. Inspect only through `bun scripts/safe-docker-inspect.ts docker container inspect NAME`; wrapper failure is final, with no raw inspection fallback |
| `Codex image testuser UID or native install verification failed` | Have the operator correct the UID mismatch or rebuild the stale or incomplete image from the pinned sources before retrying. Never change login permissions or retag an old image to bypass verification |
| `NOT RUN: docker does not answer: <error>` | Start Docker, check that `docker info` answers, then re-run |
| `NOT RUN: docker/Dockerfile.test could not be read (<error>): the base image is the one its FROM instruction names` | Restore `docker/Dockerfile.test`, or fix what the error names (its permissions, the volume), then re-run |
| `NOT RUN: docker/Dockerfile.test has no FROM instruction: …` or `NOT RUN: docker/Dockerfile.test has <n> FROM instructions: …` | Give `docker/Dockerfile.test` exactly one `FROM` instruction, naming the base image, then re-run |
| `NOT RUN: docker/Dockerfile.test's FROM instruction names no base image by a fixed name: <instruction>` | Make the `FROM` instruction name the base image by a fixed name: no `$` variable, and nothing after the name but an optional `AS <stage>`. Then re-run |
| `NOT RUN: checking whether the base image <image> exists failed: <error>` | Docker did not answer the image query: check that `docker info` answers and fix what the error names, then re-run |
| A base-image prerequisite missing | See [The base image](#the-base-image) |
| `NOT RUN: packing failed: creating <path> failed: <error>` | Fix what the error names (the run directory's volume, its free space or permissions), then re-run |
| `npm pack failed (exit <code>): …` | Run `npm install` in the worktree, then re-run |
| `NOT RUN: npm pack failed: its output named no tarball that it wrote into <path>` | Run `npm pack --dry-run` in the worktree and check that it ends with a `.tgz` file name; run `npm install`, then re-run |
| `NOT RUN: packing failed: making <path> read-only and hashing it failed: <error>` | Fix what the error names (the run directory's volume, its free space or permissions), then re-run |
| The admission lock busy: `NOT RUN: the admission lock stayed busy for 30 s: run <RUN_ID> (PID <PID>) holds it` | Another run is being admitted; re-run once its admission is done |
| `NOT RUN: the admission lock <path> could not be taken: <error>` | Check the account's lock directory, permissions and volume before retrying |
| `Unsafe or unreadable output entry` for `admission.lock` or `performance.lock` | Stop and have the Operator verify a stable, runner-owned regular file with one link. Replacing or deleting a lock can let concurrent runs bypass it. |
| A reading that fails: `NOT RUN: memory: could not read <what>: <error>` or `NOT RUN: disk: could not read <what>: <error>`, an unreadable reservation of a live run included | Fix what the line names (a cgroup file, the volume, docker, the reservation), then re-run |
| The account's home not found in `/etc/passwd` | Fix the account's password-file entry; the lock lives under that home |
| `NOT RUN: memory: <n> shard(s) need <x> GiB; <f> GiB fits under the <C> GiB ceiling` | Finish or kill idle agent-director workers and confirm their tmux sessions are gone; stop the other CI runs or builds listed; re-run once the printed non-reclaimable memory and commitments leave room for the shards and margin. Reclaimable page cache is excluded from the gate. A smaller `--shards` value, when the refusal names one, may fit now |
| A blocking container: `blocking every run: container <name>, an uncapped cscb-ci* container; /ci never removes it` | An uncapped `cscb-ci…` container, such as a run of the old serial `/ci`, blocks every run. Wait for it to finish, or stop and remove it by hand once it is not needed, then re-run |
| A labelled blocking container: `blocking every run: container <name>, an uncapped container labelled cscb-ci=1 with no live reservation (owner <RUN_ID>-<PID>); a later /ci run's sweep removes it once its owner is dead` | Wait for its owner to end; the next run's sweep removes it. If the owner stays alive, cancel it by signalling its runner PID, then re-run |
| `NOT RUN: disk: <volume> is <p>% used; this run's 1 GiB would take it to <q>%, at or over /ci's 85% disk line` | Verify ownership, physical path and disposable contents before deleting anything, because a listed name proves none of these. Free space and re-run. |
| `NOT RUN: cpu: <n> shard(s) need <c> CPUs; active /ci runs hold <h> of the 12 CI CPUs` | Wait for or cancel a listed run (signal its runner PID), or re-run with a `--shards` value that fits |
| `NOT RUN: the run's reservation could not be written: <error>` | Fix what the error names (the reservation directory under the account's home, the volume), then re-run |
| An image that differs from the worktree (the script list or a prerequisite line), or `NOT RUN: test image read-back failed: <error>` | The tree changed during the build, or Docker failed: re-run once the tree is settled and Docker answers |

When several of memory, disk and CPU fail, each is given, in that order. A run that may choose its N is judged at its isolation minimum for
these messages: at least 1, one dedicated shard per Codex login script,
and another shard when ordinary units are selected too. A mixed run
on the current tree is judged at 2 shards.

### Credentials

The launch passes through the runner's environment. Codex uses file storage.

- Every full `/ci` run and every release makes real model calls for both
  Claude Code and Codex. `CI_ANTHROPIC_API_KEY` must be set and not empty
  for the Claude real-agent scripts. Other scripts use stub `claude`;
  the bots do not use Claude Code OAuth. Codex uses the existing host
  login described below, without an additional API credential.
- The credential stage requires a Claude key only when the run, including
  prerequisites, contains a `-fmk-real-` script outside the Codex filename
  classification. Test-1 plus either or both Codex gates and no-model selections need no key.
  Any supplied key is still checked (both families in keyless selections),
  and a supplied empty key or nonempty short `GH_TOKEN` still refuses.
  Without a selected key, no Claude variable is passed to shards.
- Keys without the `sk-ant-` prefix need a nonempty `CI_ANTHROPIC_BASE_URL`
  for the gateway. Select the test model with `CI_ANTHROPIC_MODEL`.
- Supplied secrets need at least 8 characters, including the API key,
  nonempty `GH_TOKEN` and base-build token (`gh auth token`).
  Keep secrets out of URLs, model names and artifacts. The reader masks
  known secrets as `<redacted>`, but masking cannot certify a clean scan.

The [credential detector](../../../docker/README.md#credential-checks)
checks literal text and every decoded view for credential fields, known
values and token shapes. Even `api_key=` can trigger refusal. An unknown
opaque value without a field or token shape escapes detection.

The detector handles mixed JSON string and Unicode escapes, percent encoding
and form data. It refuses incomplete escapes, more than 16 decoding steps
or more than 64 distinct views including the original. Scheduler collection
also refuses a raw run of token or escape characters over 1 MiB and never
opens a host login to learn values.

Keep withheld material private when an unsafe AI diagnostic is replaced
with `{"redacted":"[REDACTED]"}`.

Scripts matching `-fmk-real-codex.sh` or `-fmk-real-codex-<suffix>.sh`
need the host login and model. The runner reads the top-level `model` in
`config.toml` under nonempty `CODEX_HOME`, otherwise `$HOME/.codex`.
It must match `[A-Za-z0-9._:/-]+` or Track B fails before launch.
This sets `CODEX_TEST_MODEL` without an override. `results.json` records
`codexModel` (null without admission) and `summary.txt` records
`recorded: codex-model <name>` on admission.

The scanner skips other values and projects only key paths as plain
`CODEX_HOST_CONFIG_KEYS` (128 KiB maximum), passed like `CODEX_TEST_MODEL`
by bare `--env` name. Both host and container require a valid projection.
The TOML limits are 1 MiB, 2,048 paths, depth 32 and 256-byte key segments.
Never print host config or environment values.

The runner requires a singly linked regular `auth.json` it owns (0600,
up to 1 MiB). It checks the JSON for a complete ChatGPT grant or single
API key, typed claims, saved sessions and valid timestamps. Refresh must
preserve login mode and established account and owner IDs. Reusing
superseded tokens fails.

Never read, copy, hash, move, relink or change a real Codex login yourself.
Never mount or copy a host Codex home or config. Keep Codex login bytes,
tokens, digests and scratch Agent Folder contents out of logs, images,
build contexts, results, archives, arguments, environment variables,
repositories, scheduler jobs and cross-host kits. Scratch paths such as
`CODEX_HOME` are metadata. Never use `docker cp` or `docker commit` on credentials
or homes. Run Codex only in disposable containers on its login host.
Rely only on agent-director for agent state. Never interpret a TUI.
The runner manages the login independently.

**Admission.** The gate, heavy runner and Guided Setup share an exclusive
`codex-login.lock` beside the login. Its 30-minute wait is separate from
ordinary admission's 30 seconds. Use local Linux Docker with matching
runner and image `testuser` UIDs. The host needs procfs access to the
same-user bootstrap process's root and mount information to pin the mounts.

**Activation and refresh.** Dedicated shards and the local Codex job bind
only the host login file read-write at `/run/codex-login/auth.json` and
disable core dumps with `--ulimit core=0`. Shards also mount their results
directory, read-only package and performance guard. Ordinary shards get no login.

Only the runner may copy the current verified login from the mount.
Prepared homes have no login. One consumer at a time gets a singly linked,
`testuser`-owned regular `$CODEX_HOME/auth.json` (0600) in its private 0700
Agent Folder on container-only tmpfs. Codex may replace it. Relaunch in
the same active home uses the current file. Guards reject symlinks and
file mounts there at every check, including cleanup.

Even on test failure, the runner confirms the writer stopped, validates
the replacement and compares both mount and host path with the last
admitted or verified bytes, device, inode, owner, mode and link count.
It refuses conflicts without writing, skips identical bytes and writes
changes in place through the mount, then syncs and verifies by read-back.
Only after verification does it remove the private file and confirm
absence before the next activation.

**Config and proof.** The harness creates no Codex `config.toml`. It must
be absent before first spawn. Only the first `postspawn` check may see
native config before the successful-spawn receipt. The second and later
checks require the durable receipt bound to that home's device and inode.
Only `tui.screen_reader_detection_done` and its parent `tui` are allowed,
even when those names occur on the host. Checks record names and unknown-key
counts, never values. The CLI uses `tui.show_tooltips=false` to prevent
the optional startup counter.

For Tests 41 and 78 and each heavy trial, passing requires ordered
`recorded: codex-auth-contract` rows matching instances and host-confirmed
handoffs. `authPhase` is `absent` at `prepare` and `before-activation`,
`active` from activation through launch, idle, any recovery and
`before-removal`, then `cleaned`. Only active rows have `privateRegular: true`.
Only cleanup has `persistenceVerified: true`. After all consumers, expect one
`recorded: codex-auth-context <script>:<trial>` (0 for gates), then
`recorded: codex-auth-private true` and `recorded: codex-auth-cleaned true`.
Stale symlink proof fails.

**Release.** Before releasing output, even on failure, the runner collects
refreshed values. Lease release requires sealed handoffs, verified retirement,
a post-retirement check of the host path, identity, permissions and bytes,
and clean scans of retired evidence and the runner log. All observed
tokens stay private in memory for masking and late scans, including
Track A at run end. Never reread a released login.

Timeout cannot prove shutdown. Failed login checks or uncertain persistence,
cleanup or secrecy fail the run, stop further login use and withhold
uncertified output. A failed close holds the lease until runner exit.
Even stopped `cscb.codex-login=true` containers block reuse. Never bypass
this check or the lock. Interrupted writes can damage the login.

For direct `scripts/real-agent-matrix.ts` runs, any `--output` must name a
new directory outside the checkout, `/test-results` and the login tree,
even with `--plan`. The host scans both streams and checks proof before
allowing another trial. A failed scan before publication withholds heavy
Codex logs. A closing scan can still fail the run if verified files remain.

Test 41 now implements native observations and the final receipt-only
D1 gate, including fault/FIFO/fidelity and actual child SIGKILL/recovery
checks. Gate delivery assertions do not require model prose or completed
answers. The separate field-readback, command-prefix, multipart, sender-identity
and duplicate-DM scenarios require exact completed native answers on the
admitted model, three independent trials each; no stop or fallback counts as
acceptance. All 15 field-readback cases run in every trial. Multipart delivery
uses the deterministic 5,000-byte body, and duplicate-DM acceptance requires
two actual identical DM take-ins before counting one.
Report the actual verdicts because observations, dry runs and synthetic
controls alone cannot establish gate, full CI or heavy acceptance.

**[Claude matrix inputs](../../../docker/README.md#matrix-inputs).** Claude scripts use `CI_ANTHROPIC_MODEL`.
`CI_ANTHROPIC_AI_MODEL` overrides it only for heavy AI criteria. Leave
the override unset for releases.

- On `preflight refused`, check both model names. The CLI hides
  `Invalid matrix model identifier` behind this message. Use 1–128 ASCII
  characters matching
  `^[A-Za-z0-9]+(?:[./-][A-Za-z0-9]+)*(?::[A-Za-z0-9.-]+)?(?:@[A-Za-z0-9.-]+)?$`.
- On `Conflicting matrix credentials`, have the Operator remove any Codex
  values from the CI key, models and gateway URL. Check the URL before
  retrying because an invalid gateway gives the same error.

  Use HTTP(S), up to 4,096 characters, with a DNS name, IPv4 or bracketed
  IPv6 host, optional port and optional path. Each path segment must match
  `[A-Za-z0-9][A-Za-z0-9._-]*`. One trailing slash is allowed. Omit userinfo,
  query, fragment, escapes, whitespace and backslashes.

Use the existing provisioning route for `CI_ANTHROPIC_*`, even when
finishing by hand. Never extract a personal key, pass credentials as
arguments or set host `ANTHROPIC_*` for CI.

The runner validates and forwards the CI family directly by bare environment
name. Setting any CI-family input selects that whole family, even if empty;
an incomplete CI configuration never borrows a personal key or base URL.
Unused native credential variables are omitted from the Docker child's
environment. Only `docker/entrypoint.sh` inside the disposable container
translates the CI family to the native names its tools require.

Give the reader the runner's environment so it can redact secrets in reports.
`wait` and `stop` read no credentials. Legacy native callers still work
when no CI input is set.

### The base image

`docker/Dockerfile.test` uses `cscb-ci-base:v20` for the new native Codex install.
CI and real-agent tests require Codex CLI `0.179.0` exactly. CSCB supports
`0.179.0` or later at runtime without checking the Codex version.

Before extraction, `docker/install-real-codex.sh` checks the published native
release archive `codex-package-x86_64-unknown-linux-musl.tar.gz` against
the repository's pinned SHA-256.
Before mounting a login, `/ci` and the local heavy runner probe the exact
image ID they will run. They compare the image verifier's digest with the
checkout and use `--verify /opt/codex/0.179.0/codex` to check the selected
executable and its companions. A version banner cannot prove that identity.

In `results.json`, `codexNative` is null until verification succeeds.
It then records the image ID, version, target, archive digest and resolved
executable. Look for the same proof under `recorded: codex-image` in
`runner.log` and `summary.txt`. The runner checks the install and model
against Test 41's `codex-native` and `codex-model` records and Test 78's
`codex-bot native=` record when selected. The heavy job verifies again
inside its container and records `codexNative` in `job-codex.json` and each trial.

For agent-director, every admission first checks the
GitHub release by tag `v<AD_VERSION>` (pre-release allowed, draft refused)
and npm `agent-director/<AD_CLIENT_VERSION>` metadata under any dist-tag,
verifies release commit/digests and package/lock consistency, and validates
a present base's release record by immutable image ID. A newer AD release
does not invalidate a published pin.

Unpublished pins, digest mismatch,
unresolved lookup and mismatched cached base produce **FAIL**, with no override,
warning or offline path, including selective/candidate runs. Appearing and
just-built bases must also pass before the test image builds.

Anonymous GitHub 403/429 can use the existing `gh` sign-in fallback. Use the
[strict-check failure codes, sign-in setup and recovery](../../../docker/README.md#pinned-agent-director-release-check):
update/commit pins and rebuild the base for drift, or restore lookup access
and retry later for service failures. A present mismatched base is not
silently rebuilt.

The base is built once per host. When
it is missing, the runner checks its build prerequisites before the
admission lock, without changing anything, and refuses when one fails:

- `docker/Dockerfile.test.base` sets exactly one `ARG AD_VERSION=x.y.z`
  with decimal components because ambiguous pins count as missing.
- `CSCB_AD_SRC_DIR` is set to a checkout of agent-director's source tree that
  holds the release tag `v<AD_VERSION>`; nothing is fetched into it;
- `skills/install-agent-director/install.sh` can be read at that tag;
- the base-build token, when one is found, is at least 8 characters.

To fix one, set `CSCB_AD_SRC_DIR` to such a checkout (or fix the base
Dockerfile), then re-run. These prerequisites are read only when the base
image is missing. The runner builds the base through
`scripts/ci-base-build.sh`. Even standalone it needs Bun for input checks
and a regular, non-symlink `docker/Dockerfile.test.base.dockerignore` to
restrict the context.
Restore that inventory on `non-runnable: base build input inventory unavailable`.
On `FAIL: image build: base image build failed (exit <code>)`, rerun
the build by hand with `--progress=plain` as
[`docker/README.md`](../../../docker/README.md#when-an-image-build-fails) says.
A base tag bump follows `docker/README.md`'s bump procedure, which also
updates this file.

## The timing summary and the duration table

The timing summary for a verified full PASS or a selective PASS follows
this order.

1. the shard-count line;
2. the build time with its base-build part, each shard's time and the total:
   `build: <s> s (base build <b> s)`, `shard-<k>: <s> s`, `total: <s> s`;
3. each script's time, `shard-<k> <file name>: <s> s (pass|fail)`;
4. the duration-table block under its introducing line, any
   `slow: <file name> took <s> s, estimate <e> s` lines and any table notes;
5. for a full run, the cap line.

Other outcomes print no timing summary; the same items are in the run's
`summary.txt` whenever the runner writes a verdict.

To refresh `tests/ci-durations.tsv`, paste the block's lines (not the
introducing line) over the whole file and commit it as an ordinary change.
The runner never writes the table. Only scripts that actually passed in that
run supply fresh measurements; carried-forward rows remain estimates.

For authorized evidence across both lanes, follow the
[measured-row and provenance procedure](../../../tests/README.md#refreshing-the-table).
After all contributing runs pass on the final source with diagnostics unset,
merge only their actual printed passed-script rows into one canonical TSV.
Retain each script/row's lane, run identity, commit and diagnostic state; use
the highest contributing measured test-1 row, with test-1 passed in every
contributing shard. Do not guess seconds, divide totals or paste successive
lane blocks as proof of complete measurement: a later block can carry older
estimates. Timing rows alone establish no runtime acceptance or default-full
PASS.

A `slow:` line does not fail the run; it means the table is stale.

## The cap line

Every full run's summary, and a full PASS's timing summary, holds the cap
line:

```text
cap from measured anon peak: <peak> GiB in shard-<k> (page cache <f> GiB) + 1 GiB margin → <cap> GiB; current cap <c> GiB
```

- It is informational. The runner never changes the cap.
- The ordinary shard cap and the Codex shard cap differ by 2 GiB. The
  reported current cap follows the source shard's actual cap when a
  source exists; without a source it uses the largest scheduled cap.
  An out-of-memory kill on a Codex shard is counted at its actual cap,
  not the smaller ordinary cap. The line does not change either cap.
- It ends with a suffix: none for a passing default full run with every anon
  peak complete; `; source after out-of-memory kill in <shards>` for a default
  full run with any kill; otherwise `; not a valid cap source: <reasons>`,
  each reason that applies, in this order: `not a default run` (a `--shards`,
  `--shard-timeout`, `--keep-going` or `--inject` full run), `run did not pass`,
  `partial anon peak (<shards>)` and `unknown anon peak (<shards>)`. A line
  with that suffix is never a reason to change the cap.
- After a kill, `(page cache <f> GiB)` reads
  `(killed for out of memory at the cap)`; when the peak reading's page cache
  could not be read, it reads `(page cache unknown)`. When no anon memory was
  read and no shard was killed, the line is
  `cap from measured anon peak: unknown, no shard's anon memory was read; current cap <c> GiB`,
  then its suffix. A selective run has no cap line.
- The cap (`SHARD_MEMORY_CAP_BYTES` in `scripts/ci-run.ts`) starts at 2 GiB,
  which is also its minimum. It is set by hand once, at delivery, in one
  committed change, to the higher of the cap the delivery verification run's
  line gives and any cap raised after a kill earlier in verification.
  Afterwards it is raised by hand only to the cap given by the line of a
  default full run with an out-of-memory kill, each time as an ordinary
  committed change.
- An out-of-memory kill in any other run fails that run, naming the shard,
  and leaves the cap as it is.

Detail: [`docker/README.md`'s The per-shard memory cap and out-of-memory kills](../../../docker/README.md#the-per-shard-memory-cap-and-out-of-memory-kills).

## Cleanup and retention

- **Every outcome**, a refusal included, triggers cleanup of reservations,
  shard containers, run-private tags and the run's own untagged images.
  The runner never forces image removal or removes an image by ID.
- **The run directory** stays unless the reader finishes printing a refusal
  or a verified full or selective PASS with its timing summary. Even then,
  cleanup requires matching status, terminal evidence and directory identity,
  a private runner-owned directory, separation from both login homes and
  only expected files. Runs past the 10-minute grace or without `directoryId` stay.
- **[Incomplete cleanup](../../../docker/README.md#ci-run-cleanup)** leaves the
  verdict and exit code unchanged. If verification fails or removal stops
  partway, the reader warns on standard error.

  `ci-verdict: automatic cleanup incomplete for <path>. Verify ownership, physical path and contents before deleting anything.`

  Leave the directory for the Operator to verify independently. A listing
  or copied status cannot prove it belongs to the finished run. Keep it
  unless its physical path is separate from both login homes and every
  remaining file is known to be disposable.
- **A dead runner** leaves its run directory. The next `/ci` sweep handles
  stale containers, reservations, tags and untagged images. A sweep cannot
  certify a pending refresh. Resolve any survivor refusal and uncertain
  login before reuse.

Detail: [`docker/README.md`'s The run's images and tags](../../../docker/README.md#the-runs-images-and-tags).
