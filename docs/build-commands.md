# Build commands

One code folder: the checkout root (`../` from this file). Run each command from that root. Document and skill links below resolve relative to this file's folder.

## Compile

`bun run typecheck` (`tsc --noEmit`).

## Lint

none: the repo has no linter or formatter configured; `bun run check:mocks` runs as part of `bun test`'s pretest.

## Unit tests

Use Bun >=1.4.1 (tested on 1.4.4), jq 1.6 or 1.7.x, and Bash 5.1 or 5.2 (jammy and noble). These jq and Bash versions are development/test expectations. The native-jq tests name the required versions if jq is missing or unsupported.

`bun test`, with a fresh scratch HOME and `SLACK_STATE_DIR` as required by [the test instructions](../tests/README.md#running-the-unit-suite).

## Fast checks

Targeted tests: `bun test <paths>` for the test files covering what changed, with the same scratch HOME and `SLACK_STATE_DIR` as the unit suite. Repo-wide guards: `bun run typecheck` (about 15 s) and `bun run check:mocks` (under 1 s).

## Integration tests

The repo's [/ci skill](../.claude/skills/ci/SKILL.md) (`$ci` on Codex): Docker-sharded run of `tests/integration`. Never pass `ANTHROPIC_*` env to it; use `CI_ANTHROPIC_*`. For lane 2b and the heavy run on this shared box, use
`bun scripts/sched-lanes/sched-lanes.ts <full-commit-sha> --output <new-dir>`.

Require its `SCHED-LANES PASS` and `REAL-AGENT-VERDICT PASS` together with
passing lane 1, lane 2a and separate Local test-75 evidence
at the same commit; missing lanes fail the combined check. Test-31 must pass
last in the kit's exclusive timing batch; submit no separate ACK job. Test 75 belongs
exactly once to `otherLanes.local`, outside Lane 1; the kit does not run it,
and `merge DIR` alone establishes no Local pass.

Retain its separate
verdict/package/runtime/client identities in the complete-population evidence;
see [the Local invocation](../tests/README.md#two-lane-integration-procedure).
Heavy counts derive from the commit's
exported matrix constants, with the reviewed inventory floor and archived
disk closure checked independently. Read the derived totals on the
`REAL-AGENT-VERDICT` line and in `report.md`, `verdict.json` and `plan.json`.

See [the scheduler contract](../docker/README.md#the-scheduler-lanes-lane-2b-and-the-heavy-run).
The local runners remain references. The live Slack acceptance run is
`/ci-live`, only when a task asks for it.

For a candidate AD dist, add `--ad-candidate-dist ABSOLUTE_DIR` to the
scheduler run command, as with `/ci`; see [the candidate procedure](../docker/README.md#candidate-agent-director-dist).
Candidate results are SELECTIVE/non-gate, with exit 3 for PASS or dry run,
and collab1 Codex is not on the candidate. They never replace the ordinary
release gate; merge reads the recorded candidate and refuses the option.

For selected scheduler work, use run-only `--scripts N,...` (31 and bursts
form one `sel-bursts` batch, ACK last), or pair
`--claude-versions V1,V2` with `--heavy-scripts FILE,...`,
`--ai-criteria N,...`, or both; see [per-script selection](../docker/README.md#per-script-selection).
Selected PASS and dry runs exit 3 with SELECTIVE/non-gate results, including
with a candidate overlay, and never replace the ordinary release gate.
Merge reads the persisted selection and refuses selector options; collab1
is not selected and its evidence is refused.

Without script selection, the operator runs `bun scripts/sched-lanes/collab1-part.ts <full-commit-sha> --output <same-dir>` from a dev2 shell with the pinned bastion SSH configuration, then `bun scripts/sched-lanes/sched-lanes.ts merge <same-dir>`. This runs test-41, test-78 and the commit-derived Codex heavy trials on gmahoney-test2 with its own login; the main driver never uses SSH. Missing or failed evidence for either gate or the heavy trials is FAIL.

Follow the [operator selection and keyless environment contract](../docker/README.md#commands-and-evidence), including refusal of Claude/OpenAI variable families and exact `GH_TOKEN`. No key or login is forwarded; candidate exclusion, SELECTIVE/non-gate scope and the same-commit evidence contract remain required. The implicit local full selection excludes Test 78, so its PASS cannot replace the required operator evidence.


## Model check

TLA+ ([PersonaDelivery.tla](../spec/tla/PersonaDelivery.tla)), checked with TLC through `bash spec/tla/ci/run_ci.sh` (`bun run tla`), which runs SANY locally and TLC only on the job scheduler. See [the model instructions](../spec/tla/README.md).
