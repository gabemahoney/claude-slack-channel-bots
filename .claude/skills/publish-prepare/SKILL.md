---
name: publish-prepare
description: Reversible half of a release — bump, version CHANGELOG.md, pack, smoke, commit + tag locally, write .publish-state.json. Nothing is pushed to origin or npm.
user-invocable: true
argument-hint: "patch|minor|major"
allowed-tools: [Bash, Read, Skill]
---

# /publish prepare

Reversible half of a `claude-slack-channel-bots` release. Bumps the version, turns `CHANGELOG.md`'s first `## Unreleased` heading into `## <version> (<UTC date>)` under a fresh empty `## Unreleased` entry, packs the tarball, smoke-tests the install, commits the release commit + annotated tag locally, and writes the `.publish-state.json` handoff manifest. Nothing is pushed to origin or npm — `/publish promote` is the irreversible follow-up.

## Skill Contract — HARD RULES

The shell scripts under `scripts/` are this skill's body. They are the ONLY authorized side-effecting commands. When any SR-X.Y guard fires, a script exits non-zero with a diagnostic on stderr describing the failure state and operator-facing recovery options.

The LLM driving /publish prepare MUST NOT, in response to any SR-X.Y failure:

- Execute side-effecting commands outside the skill's own scripts. No manual `git push`, `git pull`, `git reset`, `git tag`, `npm publish`, `npm login`, `bun install -g`, no manual edits to `package.json`, `bun.lock`, `CHANGELOG.md`, the global package.json, `.publish-state.json`, or any config file. This applies even when the failure prose *names* the command — the named command is for the operator, not the LLM.
- Invoke /publish prepare a second time within a session without first either (a) the operator fixing the precondition that the failure prose names, or (b) having the Managing Intelligence assign `write-bug` for a Bug against the skill and waiting for human guidance. The LLM must not "try again to see if it works now" or rerun /publish prepare after performing its own out-of-band fix.
- Paraphrase, omit, soften, or "interpret around" an SR-X.Y diagnostic. Report the failure verbatim to the orchestrator/operator and stop.

"The operator" means the human who invoked /publish prepare (or, when run via an orchestrator, the human responsible for that orchestrator). Every "Operator recovery:" block in script stderr addresses the operator. The LLM's only job on a non-zero exit is to surface the stderr verbatim and stop. These rules are non-negotiable; if a rule appears wrong in context, report the defect to the Managing Intelligence for `write-bug` rather than bend the contract.

**SR-2.5 passing with a note.** A host agent-director binary admitted by the installed client's minimum but below CSCB's Phase 1 floor passes with an `SR-2.5 (preflight) NOTE` on stderr saying "this CSCB release needs agent-director Phase 1 on the host" and naming [Switching over to agent-director Phase 1](../../../docs/migration.md#switching-over-to-agent-director-phase-1). Relay the note verbatim and continue to the script's exit status.

A binary passing Phase 1 but below the Agent Delivery floor instead gets the current joint-install instruction and [Upgrading to per-Bot Agent Delivery](../../../docs/migration.md#upgrading-to-per-bot-agent-delivery). Relay this note verbatim and continue too.

In either case, relay the success summary on exit 0; a host-check pass with a note does not admit server start. The operator owns installation, following [The publishing host](../../../docs/migration.md#the-publishing-host) and its current-install link; the LLM does not abort on a note, install or replace agent-director, edit files or perform remediation.

## Invocation

```text
/publish prepare <patch|minor|major>
```

Prepare freshly checks the GitHub release by tag `v<AD_VERSION>`
(pre-release allowed, draft refused), npm `agent-director/<AD_CLIENT_VERSION>`
metadata under any dist-tag, release commit/digests, package/lock agreement
and the required pinned base's provenance before Phase 1 preflight (install
and unit suite) and before any version change. `/ci` PASS does not replace this fatal SR-2.8
check; its failure exits 16 without an override or offline path. A newer AD
release does not invalidate a published pin.

Run prepare from an **unsandboxed shell with Docker daemon access**. A
sandboxed worker cannot reach Docker; there is no sandbox exception. Prepare
fails when the pinned `cscb-ci-base:vN` is absent ("base image absent; build
it"); `/ci` may still build an absent base through its normal build path.

Coordinated release order: AD publishes under npm `next` with a GitHub
pre-release, CSCB gates and prepares against it, then AD promotes to `latest`
shortly before CSCB publishes.

## Procedure

1. **Validate the bump arg.** If missing or not one of `patch`/`minor`/`major`, print the usage line above and stop. Do not run any script.
2. **Run the `/ci` gate.** Invoke the `/ci` skill via the **Skill tool** (not a bash subprocess). Require it to report PASS. Any other outcome (FAIL, ERROR, non-runnable) aborts: relay the `/ci` output verbatim, prefixed `SR-2.7 (/ci gate): `, and stop.
3. **Run `bash scripts/publish-prepare.sh <bump>` from the unsandboxed shell.** The script runs the fresh SR-2.8 pinned-release/provenance check before Phase 1 preflight, then bumps the version, versions `CHANGELOG.md`, packs the tarball, runs the smoke check, commits the release commit and annotated tag locally, and writes `.publish-state.json`. On exit 0, relay the success summary the script printed to stdout. On any non-zero exit, relay stderr verbatim and stop.

The LLM driving /publish prepare MUST NOT execute any bash command outside of `bash scripts/publish-prepare.sh <bump>`. Recovery commands named in stderr are for the operator.

## Exit code → operator recovery

| Code | SR | Failure | Recovery owner |
|------|----|---------|----------------|
| 0    | —      | success — manifest written, next step is `/publish promote` | — |
| 2    | SR-1.2 | missing/invalid bump arg | LLM: print usage; do not rerun |
| 3    | SR-10.1 | not inside a git working tree | operator: rerun from a clone of the repo |
| 10   | SR-2.1 | working tree dirty OR not on `main` | operator: commit/stash or `git checkout main` |
| 11   | SR-2.1 | `git fetch origin` failed | operator: fix network/auth; rerun /publish prepare |
| 12   | SR-2.1 | local `main` is behind or diverged from origin/main | operator: `git pull --ff-only` (behind) or resolve manually (diverged); LLM must NOT push/pull/reset |
| 13   | SR-2.2 / SR-2.3 | `bun install --frozen-lockfile`, `bun test` (run under a `mktemp -d` scratch HOME), `bun run typecheck`, or "no *.test.ts files" failed, OR `mktemp -d` could not make the suite's scratch HOME, OR the test preload guard refused to start `bun test` (its exit 78, with a `host-safety preload: refusing to start` line on stderr; commonly a `TMPDIR` inside the home directory) | operator: fix on `main`, commit, rerun /publish prepare; for `mktemp -d`, make the temp directory (`TMPDIR`, else `/tmp`) exist and be writable, then rerun /publish prepare; for the guard's refusal, point `TMPDIR` at a directory outside the home (or unset it to use `/tmp`), then rerun /publish prepare |
| 14   | SR-2.4 / SR-2.4a / SR-2.4b | not authenticated to npm, OR next version already on npm, OR npm registry is non-canonical (SR-2.4a), OR `bun pm whoami` did not succeed (SR-2.4b) | operator: `npm login` / `npm config set registry https://registry.npmjs.org/` / `bun pm login`, or pull/larger bump |
| 15   | SR-2.5 | host's agent-director check failed: no binary found, version unreadable, below the installed client's minimum, client minimum unreadable, or `scripts/ad-version-check.ts` did not complete. Failure diagnostics point to [Switching over to agent-director Phase 1](../../../docs/migration.md#switching-over-to-agent-director-phase-1), including [The publishing host](../../../docs/migration.md#the-publishing-host) where relevant. A client-admitted binary below the Phase 1 or Agent Delivery floor instead passes with an `SR-2.5 (preflight) NOTE`: relay and continue. | operator: follow stderr and [The publishing host](../../../docs/migration.md#the-publishing-host), including its current-install link; installation belongs to the operator, then rerun /publish prepare. The operator assesses an unreadable client minimum or incomplete check before any rerun; the LLM performs no installation. |
| 16   | SR-2.8 (pinned agent-director release) | fresh pinned-release lookup, runtime/client pins, Docker access, required base presence or base provenance failed before Phase 1; no version or release mutation occurred | operator: follow [the sign-in fallback setup, strict-check failure codes and cause-specific recovery](../../../docker/README.md#pinned-agent-director-release-check). `BASE_RECORD_READ_FAILED` names image, operation and cause; Docker-unreachable requires an unsandboxed shell with Docker access, absent base requires a build. No override, warning or offline path; LLM relays stderr verbatim and stops |
| 20   | SR-3.1 | `npm version <bump>` failed, OR `CHANGELOG.md` has no `## Unreleased` heading, OR its rewrite to the release's heading failed (`date -u` or `node` failed); the two `CHANGELOG.md` failures print `SR-3.1 (changelog)` | working tree rolled back (`package.json`, `bun.lock` and `CHANGELOG.md`); operator investigates npm or rewrite error, then reruns /publish prepare; with no `## Unreleased` heading, operator puts this release's notes under an `## Unreleased` heading as `CHANGELOG.md`'s first `##` entry, commits that to main, then reruns /publish prepare |
| 21   | SR-4.1 | `bun pm pack` failed or tarball internal version mismatch | working tree rolled back; operator investigates pack output |
| 22   | SR-4.2 | scratch install failed or installed version mismatch | working tree rolled back; operator inspects bun install / tarball layout |
| 23   | SR-4.3 | bin missing or smoke contract (`Usage:` + non-zero exit) violated | working tree rolled back; operator updates `src/cli.ts` or the smoke contract |
| 30   | SR-5.1 | `git add` or `git commit` failed | working tree and index rolled back to HEAD (`package.json`, `bun.lock` and `CHANGELOG.md` restored and unstaged; nothing committed); operator inspects git status / pre-commit hook, then reruns /publish prepare |
| 31   | SR-5.1 | `git tag` failed | commit IS on local `main`, NOT pushed; operator: `git reset --hard HEAD~1` then rerun /publish prepare |
| 90   | SR-8.1 | `.publish-state.json` write failed | commit + tag + tarball exist locally; operator: roll back per stderr prose, then rerun /publish prepare |

SR-3.2 (rollback) has no exit code of its own. On the 20, 21, 22, 23 and 30 failures (and any other non-zero exit from `smoke-check.sh`), the script runs `git checkout HEAD -- package.json bun.lock CHANGELOG.md` before it exits. That restores the three files to HEAD's copies in the working tree and the index alike, so after a failed `git add` or `git commit` (30) it also unstages whatever of the bump `git add` had staged. It never runs on a preflight code, 31 or 90. If the checkout itself fails, stderr carries an `SR-3.2 (rollback)` line after the failing step's own diagnostic, and the exit code is still the failing step's: the working tree may still hold the bumped version or the rewritten `CHANGELOG.md` heading, and after a failed `git add` or `git commit` the index may still have them staged, even though the step's own line says they were rolled back. Recovery owner is the operator: run `git status`, then `git checkout HEAD -- package.json bun.lock CHANGELOG.md` by hand, then follow the failing step's row above. The LLM relays both lines verbatim and stops; it runs neither command.

Backstop: `publish-prepare.sh` (and the `preflight.sh` / `smoke-check.sh` it invokes) also carries an EXIT trap that prints `SR-99.0 (uncaught)` when the script dies at an **unguarded** site — a `set -e` failure with no SR wrapper. It keeps the failing command's exit code rather than inventing one, and it never fires for the guarded exits in the table above, since every deliberate exit raises a one-way guard flag first. SR-99.0 and a per-step SR-X.Y diagnostic therefore never appear together. Recovery owner is the operator: relay the trap output verbatim so the unguarded site can be wrapped, and do not rerun.

The LLM's response on any non-zero exit is the same: relay the script's stderr verbatim, identify the recovery owner from the table above, and stop. The LLM is never the recovery owner.

## File pointers

- `scripts/publish-prepare.sh` — bump + `CHANGELOG.md` heading + pack + smoke + commit + tag + manifest write
- `scripts/ad-latest-check.ts` — fresh pinned-release and required-base check before Phase 1 (SR-2.8)
- `scripts/preflight.sh` — invoked after SR-2.8 by `publish-prepare.sh` (SR-2.1–SR-2.5)
- `scripts/ad-version-check.ts` — the host agent-director check that `preflight.sh` runs for SR-2.5 (pass, pass with the `SR-2.5 (preflight) NOTE`, or exit 15)
- `scripts/smoke-check.sh` — SR-4.2 / SR-4.3 (invoked by `publish-prepare.sh`)
- `.publish-state.json` — handoff manifest at repo root, consumed by `/publish promote`
