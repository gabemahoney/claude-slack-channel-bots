# Contributing

For working on CSCB itself. Project guides live in [docs/](docs/): [engineering](docs/engineering-guide.md), [build commands](docs/build-commands.md), [testing](docs/testing-guide.md), [test review](docs/test-review-guide.md), [documentation writing](docs/doc-writing-guide.md) and [user documentation](docs/user-docs-guide.md).

Development and unit tests require Bun >=1.4.1 (tested on 1.4.4), jq 1.6 or 1.7.x, and Bash 5.1 or 5.2 (Ubuntu jammy and noble). These jq and Bash versions are development/test expectations; see [Running the unit suite](tests/README.md#running-the-unit-suite) for isolation and early-refusal checks.

## Installing from a local worktree

To install the version of CSCB sitting in your working copy (so the globally-linked `claude-slack-channel-bots` binary runs your local sources), use the helper script rather than `bun install -g .`:

```sh
./scripts/install-local.sh
```

`bun install -g .` (and the equivalent `bun install -g <local-path>`) is broken on Bun 1.3.13 — it inserts an invalid empty-string dependency key into `~/.bun/install/global/package.json` and then any subsequent global op fails with `error: Package "@" has a dependency loop` (upstream: [oven-sh/bun#24207](https://github.com/oven-sh/bun/issues/24207)). The script uses `bun add -g file:<abs-path>` instead, and pre-emptively strips any empty-string entry a prior `bun install -g .` may have already left behind.

Bun runs this install's postinstall in the worktree itself, a git checkout, so the postinstall writes the skeleton config files but leaves `~/.claude/skills/` alone: it makes no new link into the worktree, and a link already there keeps pointing where it did. While this install is in place, though, the global package `~/.bun/install/global/node_modules/claude-slack-channel-bots` resolves into your worktree, so a `debug-slack-channel-bots` link into it, as an install of the published package makes, reads the worktree's copy of the skill until you reinstall the published package ([Quick Start](README.md#quick-start)).

## Direct invocation for development

Skip the CLI and run the server directly with Bun for development or debugging:

```sh
bun src/server.ts
```

It follows the same [start rules](docs/reload.md#start-rules) as `start`. With no last-applied record, a missing `config.json` stops it with `[slack] Fatal: configuration error — The configuration file "<path>" does not exist. The server requires the configuration file to start.` On startup the server prints the persona count, the MCP endpoint and example config:

```text
[slack] Loaded persona config: 2 persona(s)
[slack] MCP server listening on http://127.0.0.1:3100/mcp

Save this to ~/.claude/slack-mcp.json:
{
  "mcpServers": {
    "slack-channel-router": {
      "type": "http",
      "url": "http://127.0.0.1:3100/mcp"
    }
  }
}

Then launch Claude from a project directory with:
  claude --mcp-config ~/.claude/slack-mcp.json
```

With `SLACK_DRY_RUN=1`, `[slack] Running in dry-run mode — Slack disabled` follows the persona count.

---

## TLA+ model checks

- Each model lists the behaviour it covers (actions, invariants and assumptions) and the source files that implement it.
- Update the model during development whenever a change alters listed behaviour. Review records a verdict: model unaffected because X, or model updated with a passing run. Judge whether the change alters what the model claims; file byte identity is not the test.
- For a bug that breaks a modeled property, fix the model first to reproduce the bug, then fix the code.
- Edit the model with each change, but run it once per batch: at the Epic integration gate, or once for a group of Bug fixes merged together. Run on the job scheduler; split big runs by Init or constants rather than raising budgets. A change cannot merge to main until a passing run covers its model edit.
- Release runs no model checks. It only confirms that every merged change since the last release has a verdict; handle a missing verdict then as a development miss.

## Release process

Confirm release authority and host restrictions with the responsible operator before running release commands. On a switch-over host where promotion or restart is delegated, use prepare and the authorized remote steps; do not run promote or restart locally. The steps below describe the tooling, not permission to run it.

CSCB releases are cut with the `/publish` skill from a clean checkout of `main` on a dev box that has `npm login` against the publishing account. See [What happens during a release](#what-happens-during-a-release) for the publication and installation sequence, including GitHub release creation after tag push.

Before a release, every finished change must be merged to main.

### Invocation

```text
/publish <patch|minor|major>
```

The bump kind is **required** — there is no default. The skill exits with a usage line if the argument is missing or not one of `patch`, `minor`, `major`.

### Preflight gates

Before preparing release artifacts, `/publish` enforces seven fail-fast gates. Any failure aborts before the version is bumped, the tarball is packed, or anything is committed:

1. **Clean working tree on `main` in sync with origin/main.** No uncommitted changes; HEAD branch is `main`; `main` is exactly equal to `origin/main` after `git fetch origin`.
2. **Tests exist and pass.** At least one `*.test.ts` file under `tests/`, and `bun test`, run with a fresh scratch HOME, exits zero.
3. **Typecheck passes.** `bun run typecheck` exits zero.
4. **npm authenticated.** `npm whoami` exits zero (run `npm login` first if not).
5. **Next version not already published.** `npm view claude-slack-channel-bots@<next-version> version` must report nothing.
6. **The host's agent-director is one the client accepts (SR-2.5).** `scripts/ad-version-check.ts` finds the host's agent-director binary, reads its version and compares it with the installed agent-director client's minimum (`min_binary_version` in its `dist/version-floor.json`), the same decision as `bun run install-check` (see [Checking your agent-director install](docs/agent-director.md#checking-your-agent-director-install)). A missing binary, a version that cannot be read, a binary below the client's minimum or a minimum that cannot be read stops the release with preflight exit 15 (`AD_VERSION_CHECK_FAIL_EXIT_CODE`) and one `SR-2.5 (preflight)` line naming the docs/migration.md section "Switching over to agent-director Phase 1"; for a missing binary or one below the client's minimum it names that section's block ["The publishing host"](docs/migration.md#the-publishing-host). A binary admitted by the client's minimum but below either CSCB feature floor passes with an `SR-2.5 (preflight) NOTE` on stderr that the server will not start on it; a binary passing Phase 1 but below Agent Delivery gets the current joint-install instruction.

   Relay either note verbatim and continue to the script's exit status, relaying the success summary on exit 0. The operator owns installation through [The publishing host](docs/migration.md#the-publishing-host) and [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery); the LLM performs no remediation, and a host-check pass does not admit server start.
7. **`/ci` integration suite passes (SR-2.7).** The full Docker-based integration test suite is run via the `/ci` skill and must report PASS. **`/ci` is mandatory and has no opt-out flag** — release without an unbroken integration run is not possible through this skill.

**Prepare recheck: pinned agent-director release and base provenance (SR-2.8).** Before Phase 1 preflight (including install and the unit suite), prepare freshly checks the GitHub release by tag `v<AD_VERSION>` (pre-release allowed, draft refused), npm `agent-director/<AD_CLIENT_VERSION>` metadata under any dist-tag, release commit/digests, package/lock agreement and the required pinned base's identity, using the existing `gh` sign-in fallback on anonymous GitHub 403/429. A newer AD release does not invalidate a published pin.

Run prepare from an **unsandboxed shell with Docker daemon access**: a sandboxed worker cannot reach Docker, and there is no sandbox exception. Prepare fails when its pinned `cscb-ci-base:vN` is absent ("base image absent; build it"); `/ci` may still build an absent base through its normal build path.

This supports the coordinated release order: AD publishes under npm `next` with a GitHub pre-release, CSCB gates and prepares against it, then AD promotes to `latest` shortly before CSCB publishes.

Unpublished pins, mismatched digests, unresolved lookups, unavailable Docker, an absent base or invalid base provenance abort with exit **16**, before Phase 1 and any version change, pack, commit, tag or manifest. No warning, offline path or override is available; `/ci` PASS does not replace this recheck. `BASE_RECORD_READ_FAILED` names the image, operation and cause; see [sign-in setup, failure codes and recovery](docker/README.md#pinned-agent-director-release-check).

### Additional release checks

Run the frozen-lockfile install, unit suite with the scratch HOME described in [tests/README.md](tests/README.md#running-the-unit-suite), and typecheck. Docker must be available for `/ci` and prepare; `/ci` on a host without the pinned base image also needs `CSCB_AD_SRC_DIR` as [docker/README.md](docker/README.md) describes, while prepare requires that base to be built already. Supply integration credentials through `CI_ANTHROPIC_*` as the `/ci` skill specifies, never raw host credentials.

For a change to delivery, tag description or tested agent versions, the [heavy leg](tests/README.md#heavy-inventory-and-invocation) must pass on the final build. Check that result separately: successful publish preflight does not establish it.

For full checks, run lane 2b and the heavy matrix with the development-only
[scheduler lanes kit](docker/README.md#the-scheduler-lanes-lane-2b-and-the-heavy-run):

```sh
bun scripts/sched-lanes/sched-lanes.ts FULL_40_HEX_COMMIT --output /absolute/run-dir
```

Leads must run scheduler bursts only through this exclusive batch kit (the
AD gate kit for AD release gates). One 5-CPU job runs test-1, the 17 bursts
ascending and test-31 last; no ad hoc/shared burst submissions or separate ACK
job. The 58 Claude invocations run on scheduler test hosts. An
operator with the pinned bastion SSH configuration then runs the Codex part
from their dev2 shell, using the same commit and output directory:

```sh
bun scripts/sched-lanes/collab1-part.ts FULL_40_HEX_COMMIT --output /absolute/run-dir
bun scripts/sched-lanes/sched-lanes.ts merge /absolute/run-dir
```

Test-41 and the 15 Codex trials run on gmahoney-test2 with its own login
and gpt-6.1-sol. None of these workloads runs on dev2; the main driver never
uses SSH. No key or login is forwarded. Follow the linked kit contract for
caps, burst isolation, evidence and resume.

Every PR changing `tests/runner.sh` must review the complete implementation
for safe timing-batch cleanup and lock ordering, then add its SHA-256 to frozen
`REVIEWED_TIMING_RUNNER_SHA256` in `scripts/ad-gate/ad-gate.ts`. A maintained
unit test pins the repo's runner hash to that list; matching snippets is
insufficient. Release leads must use a runner whose reviewed hash is recorded
or obtain that review and hash update before a timing gate.

Require `SCHED-LANES PASS` and `REAL-AGENT-VERDICT PASS`, plus passing lane 1,
lane 2a evidence at the same commit; the kit batch includes test-31 PASS. Check complete,
nonoverlapping integration coverage apart from repeated test-1. Missing,
failed or unfinished work fails the combined gate; a subset or dry run
establishes no release verdict.

The explicit `--collab1-commit` exception is
for proof comparisons only: even a passing proof with byte-identical tests
is not release evidence. The local runners remain references, and these
test results do not change release approval requirements.

Release notes follow [the documentation guide](docs/doc-writing-guide.md#release-notes-changelogmd). Record user-visible/breaking changes in the change that makes them. Keep one first `## Unreleased`; prepare versions it. The maintained migration runbooks and frozen CHANGELOG copies follow that guide's distinct rules.

### What happens during a release

After all gates pass, the skill, in this order:

1. Bumps `package.json` and `bun.lock` to `<next-version>` (no commit, no tag yet), and turns `CHANGELOG.md`'s `## Unreleased` heading into `## <next-version> (<UTC date>)` under a fresh empty `## Unreleased` entry. With no `## Unreleased` heading, the release stops here and the working tree is rolled back.
2. Packs the release tarball with `bun pm pack` and verifies its internal version matches.
3. Scratch-installs the tarball into a temp `BUN_INSTALL` and runs the bin smoke check (non-zero exit + `Usage:` in stderr). Any failure here rolls back the working tree and aborts — no commit, no push, no publish.
4. Creates the `Release v<version>` commit (`package.json`, `bun.lock` and `CHANGELOG.md`) and the annotated `v<version>` tag locally.
5. Pushes the release commit to `origin/main`.
6. Publishes the smoke-tested tarball with `npm publish <tarball-path>` (the smoke-tested artifact bytes — not a repack from CWD).
7. Pushes the `v<version>` tag to `origin`.
8. Creates the GitHub release at `v<version>` (SR-5.5), or skips creation when `gh release view` finds it; both calls use `--repo owner/repo` from origin's validated push URL and `GH_HOST=github.com`. Creation uses `--verify-tag --title v<version>`, with `--latest` for a final version or `--prerelease` for a prerelease. Notes contain the version's `CHANGELOG.md` section followed by `Install pair: claude-slack-channel-bots <version> + agent-director <pinned client>`, with the section, version and client pin read from the prepared commit.
9. Polls the npm registry every 5 seconds for up to 10 minutes until the new version is visible, printing a progress line every ~30 seconds. npm propagation commonly takes a few minutes, so a multi-minute wait here is normal.
10. Sanitizes the bun-1.3.13 empty-string-dependency-key poison from the global `package.json` (see [Installing from a local worktree](#installing-from-a-local-worktree)), removes any pre-existing global install, then runs `bun install -g claude-slack-channel-bots@<version>` — the exact command an end user would run — and verifies the installed bin resolves under `~/.bun/install/global/` at the published version. If the `claude-slack-channel-bots` on PATH resolves somewhere else (an install in another bun prefix shadowing this one), the diagnostic names the shadowing path, the symlink chain, and the manual fix.
11. Attempts `bun pm -g trust` when the global manifest lacks the package's trust entry, then checks both postinstall files. A missing file is a warning, not a release failure; follow [Postinstall file recovery](#postinstall-file-recovery).
12. Prints a success summary identifying the published version, npm URL, GitHub release URL, resolved local install path, and the next-operator-action command.

Before any push or publish, promote reads `package.json` and `CHANGELOG.md` from the manifest's prepared commit. Its version must match the manifest, its agent-director client pin must be readable, and its CHANGELOG must have an H2 section whose version token exactly matches that version; working-copy edits do not change these inputs.

Promote also requires `gh` on PATH and exactly one supported github.com push URL for origin, resolved with `git remote get-url --push --all origin`. Supported forms are `https://github.com/owner/repo`, `git@github.com:owner/repo` and `ssh://git@github.com/owner/repo`, with optional `.git` and trailing slash; another host, unsupported URL syntax or multiple push destinations fails the check.

These input/destination failures exit 1 before remote writes and preserve `.publish-state.json`. The operator follows stderr: install/authenticate `gh`, correct origin's push destination, or restore a consistent prepared release and rerun prepare where directed; editing only working-copy notes or the pin does not repair the prepared commit.

### After the skill exits

The dev box now has the freshly-published version installed globally as a real copy, but the running CSCB daemon is still on the prior version. Where the responsible operator authorizes a local restart, swap the daemon over; otherwise hand installation and restart to its designated operator:

```sh
claude-slack-channel-bots clean_restart --server
```

This gracefully exits the managed Claude Code sessions, stops and restarts the server on the new binary, and brings each session back up. Run it from a terminal, not from a bot's session: a bot that runs it ends its own session, and the command dies before it starts the server again. See [`clean_restart`](docs/cli.md#claude-slack-channel-bots-clean_restart) for full behavior.

### Release rollback and install boundaries

Prepare rolls `package.json`, `bun.lock` and `CHANGELOG.md` back from HEAD on bump/pack/smoke failures and failed release add/commit (exit 30), restoring the index too. It does not roll back preflight, tag (31) or manifest (90) failures. A failed rollback emits its own diagnostic and retains the original failure's exit code. Inspect the state and follow the recovery below; do not assume the rollback succeeded.

Push the release commit, publish the exact smoke-tested tarball, push the tag, then create the GitHub release before registry polling and local installation. Never repack for publication or push the tag before npm succeeds, so the remote tag does not promise an unpublished version. Use `/publish promote` to resume this sequence after the operator resolves a push, publish, tag or GitHub-release failure; completed steps are skipped on retry (npm requires a matching `dist.shasum`).

Promote's expected global prefix is `${BUN_INSTALL:-$HOME/.bun}/install/global`; it need not be the only prefix. Its shared shadow report warns before install (SR-7.0) and fails verification with exit 72 if another prefix still wins afterward (SR-7.4). That failure does not undo an already published release. Promote reports another prefix; it never deletes it. Remediation must preserve every `install/cache` and repoint the PATH shim rather than delete it. `sanitize-global.sh` is best-effort, canonical-prefix-only and always exits zero.

Postinstall file verification is non-fatal during promotion; the script attempts trust, then checks the config and MCP scaffolds using the CLI-compatible state-directory resolver. Missing config prevents start; missing MCP config prevents default persona connections. For operator recovery, follow [Postinstall file recovery](#postinstall-file-recovery) and host-specific release guidance before any global reinstall or restart.

### Postinstall file recovery

The files on disk are the only pass criterion: `config.json` in the state directory and `~/.claude/slack-mcp.json`.
Skill-link convenience is not a server prerequisite.

The state directory is `SLACK_STATE_DIR` when it is set, else `~/.config/claude-slack-channel-bots`. Until the server's first start moves the old directories, the check may use an old one instead: `~/.config/cscb` first, then `~/.claude/channels/slack`. It uses that old directory while a live server's `server.pid` is there, or while it holds the real `config.json` (or a `server.pid`) and the new default holds none.

With supported Bun, run `bun pm -g untrusted` and run `bun pm -g trust claude-slack-channel-bots` only if it lists the package. Trust is optional; the files on disk are the only pass criterion.

The `0 scripts ran … already trusted` exit 1 is harmless and never a rollback trigger.

If `config.json` or `~/.claude/slack-mcp.json` is missing, run:

```sh
(cd "${BUN_INSTALL:-$HOME/.bun}/install/global/node_modules/claude-slack-channel-bots" && bun run postinstall)
```

Re-check both files before proceeding. Both files present passes even if trust is unavailable or the global manifest has no trust entry.

### Diagnostic contract in the release scripts

Every non-zero exit from a release script must carry an `SR-X.Y` diagnostic on stderr naming the failing step and the operator's recovery action. The driving LLM relays that stderr verbatim and stops, so the stderr is the whole artifact the human gets — it must be unambiguous.

Two mechanisms enforce this in `publish-prepare.sh`, `publish-promote.sh`, `preflight.sh`, `smoke-check.sh`, and `install-local.sh`; new code in those scripts must honor both:

- **Guarded exits.** Print the `SR-X.Y` line, then exit via `sr_exit <code>` rather than a bare `exit <code>`. `sr_exit` raises a one-way `SR_GUARDED_EXIT` flag before exiting, which tells the backstop this failure is already described.
- **The SR-99.0 backstop.** Each script installs an EXIT trap that prints `SR-99.0 (uncaught)` when it exits non-zero *with the flag unset* — i.e. a `set -e` death at a site nobody wrapped. It preserves the failing command's exit code and reports the command text, so the unguarded site can be found and wrapped.

Consequences worth knowing before editing these scripts:

- Do not use a list of accepted exit codes instead of the flag. Such a list silently rots the moment a new SR code is added; the flag needs no bookkeeping.
- `sr_exit` must run in the script's own shell. Inside a subshell or command substitution the flag would be set in the child only, and the backstop would fire anyway. A helper that must fail from a subshell should `return 1` and let its call site do `|| sr_exit <code>`.
- A correct run therefore produces exactly one SR block per failure (a failed SR-3.2 rollback is a second failure, with its own block after the failing step's). Seeing `SR-99.0` alongside a per-step `SR-X.Y` means the guard was bypassed, not that two things failed.

`scripts/sanitize-global.sh` is exempt: all of its deliberate exits are 0 (it is belt-and-suspenders by design), so it has nothing to guard. `scripts/install-local.sh` is a developer helper outside the release path, so its one guarded failure prints an `[install-local]` diagnostic rather than an `SR-X.Y` one — but it still routes that exit through `sr_exit`, for the same reason.

### Recovery actions by failure mode

Every failure path in `/publish` emits a diagnostic identifying the failing SR sub-step and the operator's recovery action — the operator should not need to read the skill source. Common modes:

| Failure | Diagnostic prefix | Recovery |
|---|---|---|
| Dirty tree / wrong branch / diverged main | `SR-2.1 (preflight)` | Commit/stash, checkout main, or sync with `git pull --ff-only origin main`; rerun `/publish`. |
| Lockfile out of sync | `SR-2.2 (preflight)` | Run `bun install`, commit the updated `bun.lock` to main, rerun. |
| No tests / failing tests / failing typecheck | `SR-2.3 (preflight)` | Add or fix tests / types, commit to main, rerun. |
| `mktemp -d` could not make the suite's scratch HOME | `SR-2.3 (preflight)` | Make sure the temp directory (`TMPDIR`, else `/tmp`) exists and is writable, rerun. |
| The test preload guard refused to start `bun test` (its exit 78; the guard's `host-safety preload: refusing to start` line above names the rule and the home; commonly a `TMPDIR` inside the home directory) | `SR-2.3 (preflight)` | Point `TMPDIR` at a directory outside the home (or unset it to use `/tmp`), rerun. |
| `npm whoami` fails | `SR-2.4 (preflight)` | `npm login`, rerun. |
| Version already on npm | `SR-2.4 (preflight)` | Pull latest main (or pick a larger bump), rerun. |
| npm registry is non-canonical (would publish to the wrong registry) | `SR-2.4a (preflight)` | `npm config set registry https://registry.npmjs.org/` (or confirm intent — e.g., this is deliberately a fork), rerun. |
| `bun pm whoami` fails (no bun identity for the post-publish `bun install -g`, SR-7.3) | `SR-2.4b (preflight)` | `bun pm login` (note: bun's auth is separate from npm's; both must be in place), rerun. |
| Host's agent-director binary not found, its version cannot be read (no version, a version the client's strict rule cannot parse, or the client could not reach the binary), or it is below the installed agent-director client's minimum; or that minimum cannot be read (no client installed, or its `version-floor.json` missing or unparseable); or `scripts/ad-version-check.ts` did not run to completion | `SR-2.5 (preflight)` (exit 15) | Follow the diagnostic's operator recovery in [Switching over to agent-director Phase 1](docs/migration.md#switching-over-to-agent-director-phase-1), including [The publishing host](docs/migration.md#the-publishing-host) and its current-install link; installation belongs to the operator, then rerun. An unreadable client minimum names `min_binary_version` in `agent-director/dist/version-floor.json` and what was found; SR-2.2 has already installed what `bun.lock` pins, so rerunning as is will not change it: report the output verbatim and assess the installed agent-director client before any rerun. When the check did not run to completion, report its output verbatim; the check's state is indeterminate, so do not rerun until the operator has assessed. |
| `/ci` not runnable or non-PASS | `SR-2.7 (/ci gate)` | Start Docker / supply `CI_ANTHROPIC_*` as the `/ci` skill requires / on a host without `cscb-ci-base:v23`, export `CSCB_AD_SRC_DIR` (see `docker/README.md`'s "How the base gets the release"), or fix the integration regression, then rerun. |
| Pinned AD release lookup, runtime/client pin, Docker access, required base presence or base identity failure | `SR-2.8 (pinned agent-director release)` (exit 16) | Follow [the sign-in fallback setup and cause-specific recovery](docker/README.md#pinned-agent-director-release-check): Docker-unreachable requires an unsandboxed shell with Docker access; absent base requires a build. Phase 1 has not run and no version mutation occurred. |
| Bump / pack / scratch-install / smoke failure | `SR-3.1` or `SR-4.x` | Working tree is rolled back automatically. Investigate the upstream error, then rerun. |
| `CHANGELOG.md` has no `## Unreleased` heading, or its rewrite to the release's heading failed (`date -u` or `node` failed) | `SR-3.1 (changelog)` (exit 20) | Working tree is rolled back automatically (`package.json`, `bun.lock` and `CHANGELOG.md`). With no heading, put this release's notes under an `## Unreleased` heading as the file's first `##` entry, commit that to main, then rerun. Otherwise investigate the error above, then rerun. |
| The rollback after a prepare failure itself failed (its `git checkout HEAD -- package.json bun.lock CHANGELOG.md` errored) | `SR-3.2 (rollback)`, after the failing step's own diagnostic; no exit code of its own, so the exit code is that step's | The working tree may still hold the bumped version or the rewritten `CHANGELOG.md` heading, and after a failed `git add` or `git commit` the index may still have them staged, even though the step's own line says they were rolled back. Run `git status` to inspect, then `git checkout HEAD -- package.json bun.lock CHANGELOG.md` by hand, then follow the failing step's recovery. |
| The release commit's `git add` or `git commit` failed (e.g. a pre-commit hook) | `SR-5.1 (release commit)` (exit 30) | Working tree and index are rolled back to HEAD automatically (`package.json`, `bun.lock` and `CHANGELOG.md` restored and unstaged); nothing is committed. Inspect `git status` and fix the cause, then rerun. |
| The release tag's `git tag -a` failed | `SR-5.1 (release tag)` (exit 31) | The release commit is on local `main`, not pushed; no manifest was written, and cleanup removed the packed tarball. `git reset --hard HEAD~1`, then rerun. |
| `.publish-state.json` could not be written, or the tarball's sha1 could not be computed | `SR-8.1 (manifest write)` (exit 90) | The release commit and tag are on local `main`, nothing is pushed, and the smoke-tested tarball is kept on disk at the path the diagnostic names (cleanup removes it only on a failure before the tag lands, exit 31 included). Follow the diagnostic: roll back with `git reset --hard origin/main && git tag -d v<version> && rm -f <tarball>`, then rerun; after a failed write the diagnostic also allows writing `.publish-state.json` by hand instead. |
| Missing `gh`; unreadable prepared commit metadata, version/manifest mismatch, absent exact-version notes or client pin; unreadable/unsupported/multiple origin push destinations | `promote (precondition)` (exit 1) | This run pushed and published nothing; manifest preserved. Follow stderr: install/authenticate `gh`, configure one supported github.com origin push URL, or restore a consistent prepared release and rerun prepare where directed. Working-copy edits alone do not change the prepared inputs. |
| `git push origin main` failure | `SR-5.2 (push commit)` | The release commit + tag are local-only; manifest preserved. Resolve the push issue and rerun `/publish promote`, or abandon the prepared release per stderr. |
| `npm publish` failure or published `dist.shasum` mismatch | `SR-5.3 (npm publish)` | Commit is on origin; manifest and smoke-tested tarball preserved. Fix the publish issue and rerun `/publish promote`; if the version already exists with different content, follow stderr's content-drift recovery instead. |
| `git push origin v<version>` failure | `SR-5.4 (push tag)` (exit 52) | npm has the release and origin has the commit; the tag push is incomplete and the GitHub release step has not run. Preserve the manifest, resolve the push issue and rerun `/publish promote` to finish both steps. |
| GitHub release notes preparation or creation failure | `SR-5.5 (GitHub release)` (exit 53) | npm has the release and origin has the commit and tag; manifest preserved. Resolve the GitHub CLI/authentication or notes failure, then rerun `/publish promote`. Completed steps, including an existing GitHub release, are skipped; no npm or tag rollback is needed. |
| Registry not visible within 10 minutes | `SR-6.1 (registry verification)` | Propagation lag only; the release succeeded. Re-confirm with `npm view claude-slack-channel-bots@<version> version`, then proceed manually with `bun install -g` and, from a terminal (not from a bot's session), `clean_restart --server`. |
| Post-publish install failure | `SR-7.3 (post-publish install)` | Dev box has no global install. Re-run `bun install -g claude-slack-channel-bots@<version>` manually until it succeeds, then, from a terminal (not from a bot's session), `clean_restart --server`. |
| Post-publish verification failure — wrong version, or bin not on PATH | `SR-7.4 (post-publish verification)` | The release is published; only the local install is wrong. `bun remove -g claude-slack-channel-bots && bun install -g claude-slack-channel-bots@<version>`, then, from a terminal (not from a bot's session), `clean_restart --server`. |
| Post-publish verification failure — the bin on PATH resolves **outside** `${BUN_INSTALL:-$HOME/.bun}/install/global/` (an install in another bun prefix, or a worktree symlink farm, shadowing this one) | `SR-7.4 (post-publish verification)`, exit 72 — preceded by an `SR-7.0` warning at the top of Phase 7 | The release is published **and correctly installed**; clear PATH shadowing using the report's exact `rm -rf <stale-prefix>/install/global` + `ln -sfn` sequence, preserving every `install/cache` directory and repointing the PATH shim rather than deleting it. Complete [Postinstall file recovery](#postinstall-file-recovery), then, from a terminal (not from a bot's session), `clean_restart --server`, and delete the manifest. Do not rerun `/publish promote`. |
| Postinstall did not run — `config.json` / `slack-mcp.json` still missing after install (fresh global prefix with no `trustedDependencies` entry) | `SR-7.4b (postinstall trust)` — **warning only, exit code unchanged** | The release is fully delivered. Follow [Postinstall file recovery](#postinstall-file-recovery). |
| A release script died at a site with no SR wrapper (backstop) | `SR-99.0 (uncaught)` | State of the release is indeterminate. Relay the trap output verbatim — it names the script and the failing command — and do not rerun `/publish` until a human has assessed. Wrap the identified site with a real SR-X.Y diagnostic before the next release. |
