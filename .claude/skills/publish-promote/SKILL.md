---
name: publish-promote
description: Irreversible half of a release — read .publish-state.json, push commit, npm publish, push tag, create GitHub release, poll registry, sanitize globals, reinstall, verify. Idempotent on retry.
user-invocable: true
allowed-tools: [Bash, Read]
---

# /publish promote

Irreversible-but-short half of a `claude-slack-channel-bots` release. Reads `.publish-state.json` (written by `/publish prepare`), verifies the prepared commit, local tag and tarball against the manifest, then pushes the commit, publishes the tarball to npm, pushes the tag, creates the GitHub release, polls the registry, sanitizes the global package.json, reinstalls, and verifies.

Idempotent where possible: an already-pushed commit, an already-published version (with matching `dist.shasum`), an already-pushed tag, and an existing GitHub release are all treated as successful skips. The post-install + verify always runs.

On success the working tree is left free of promote-induced `package.json` / `bun.lock` drift: the post-publish `bun -g` calls run from `$HOME` (a directory with no `package.json`) so bun cannot rewrite the local `package.json` / `bun.lock` during the global install, and a post-verify snapshot (SR-7.5) reverts any residual `package.json` / `bun.lock` drift the global install did induce, as a belt-and-suspenders safety net. Dirt in other files, or `package.json` / `bun.lock` dirt that pre-existed the release, is left untouched (SR-7.5 warns but still exits 0).

## Skill Contract — HARD RULES

The shell script `scripts/publish-promote.sh` is this skill's body. It is the ONLY authorized side-effecting command. When a precondition or a fatal SR-X.Y guard fires, the script exits non-zero with a diagnostic on stderr describing the failure state and operator-facing recovery options. SR-7.0, SR-7.4b and SR-7.5 are warn-only — they print an `SR-X.Y … WARNING` block on stderr and the release continues (see their paragraphs below the exit-code table).

The LLM driving /publish promote MUST NOT, in response to any failure:

- Execute side-effecting commands outside the skill's own script. No manual `git push`, `git pull`, `git reset`, `git tag`, `npm publish`, `npm login`, `bun install -g`, no manual edits to `package.json`, `bun.lock`, the global package.json, `.publish-state.json`, or any config file. This applies even when the failure prose *names* the command — the named command is for the operator, not the LLM.
- Invoke /publish promote a second time within a session without first either (a) the operator fixing the precondition that the failure prose names, or (b) having the Managing Intelligence assign `write-bug` for a Bug against the skill and waiting for human guidance. The LLM must not "try again to see if it works now" or rerun /publish promote after performing its own out-of-band fix. Note: /publish promote IS designed to be safely rerun by the operator after they resolve a transient failure (push/publish/tag/GitHub release are idempotent), but that decision belongs to the operator, not the LLM.
- Paraphrase, omit, soften, or "interpret around" an SR-X.Y diagnostic. Report it verbatim to the orchestrator/operator. For a fatal guard (non-zero exit) that means report verbatim **and stop**; for a warn-only guard (SR-7.0, SR-7.4b, SR-7.5) it means report verbatim **and continue** — an exit 0 that carried one of those warnings is still a completed release. The ban on executing the named remediation commands applies to warnings exactly as it does to failures.

"The operator" means the human who invoked /publish promote (or, when run via an orchestrator, the human responsible for that orchestrator). Every "Operator recovery:" block in script stderr addresses the operator. The LLM's only job on a non-zero exit is to surface the stderr verbatim and stop. These rules are non-negotiable; if a rule appears wrong in context, report the defect to the Managing Intelligence for `write-bug` rather than bend the contract.

## Invocation

```text
/publish promote
```

No arguments. The bump kind, target version, commit SHA, tag, and tarball path are all read from `.publish-state.json`. If the manifest is missing, the script refuses with an explicit "run /publish prepare first" message.

## Procedure

1. **Run `bash scripts/publish-promote.sh` with the Bash tool's maximum timeout (`timeout: 600000`, i.e. 600s).** The default 120s tool timeout is shorter than the SR-6.1 registry poll alone (a 10-minute window), so the default would kill the script mid-poll — after publish has already happened. The script reads `.publish-state.json`, verifies every precondition (manifest present and well-formed, HEAD and local tag match its commit, that commit's `package.json` version matches the manifest, tarball exists with matching sha1, `gh` on PATH, readable exact-version H2 section and client pin from that commit, one supported github.com push destination for origin), then idempotently pushes the commit, publishes the tarball, pushes the tag, creates the GitHub release (SR-5.5), polls the registry, sanitizes the global package.json, checks for a shadowing install (SR-7.0), removes any prior global install, reinstalls from npm, verifies, attempts postinstall trust and checks the files (SR-7.4b), and snapshots the working tree (SR-7.5). On exit 0, relay the success summary the script printed to stdout (the manifest has been deleted — the release is complete). On any non-zero exit, relay stderr verbatim and stop.

Release version and agent-director pin come from `package.json` in the manifest's prepared commit; the exact-version H2 section comes from that commit's `CHANGELOG.md`. Uncommitted edits to either working-copy file do not change these release inputs.

Origin must have exactly one push URL, resolved with `git remote get-url --push --all origin`: `https://github.com/owner/repo`, `git@github.com:owner/repo` or `ssh://git@github.com/owner/repo`, with optional `.git` and trailing slash. Both `gh release view` and `gh release create` use `--repo owner/repo` derived from that push URL and `GH_HOST=github.com`; commit/tag idempotency reads use the same destination, and the success-summary release URL names that repository.

The LLM driving /publish promote MUST NOT execute any bash command outside of `bash scripts/publish-promote.sh`. Recovery commands named in stderr are for the operator.

## Exit code → operator recovery

| Code | SR | Failure | Recovery owner |
|------|----|---------|----------------|
| 0    | SR-9.1 | release complete; manifest deleted | — |
| 1    | precondition | manifest missing/corrupt, HEAD ≠ manifest commit, local tag missing/wrong, prepared metadata/manifest mismatch, unreadable prepared `package.json` or `CHANGELOG.md`, missing exact-version H2 section or client pin in that commit, tarball missing/sha1 mismatch, smoke_passed=false, `gh` missing, or unreadable/unsupported/multiple origin push destinations | operator: follow stderr. Prepared-input/origin/`gh` failures precede remote writes and preserve the manifest. Install/authenticate `gh`, configure one supported github.com origin push URL, or restore a consistent prepared release, rerunning prepare where directed; changing only working-copy notes/pin cannot repair prepared content. |
| 50   | SR-5.2 | `git push origin main` failed | commit + tag local; nothing pushed/published; manifest preserved; operator resolves push and reruns /publish promote (idempotent), OR rolls back per stderr |
| 51   | SR-5.3 | `npm publish` failed, OR version exists on npm with mismatched dist.shasum | commit IS on origin/main; npm state depends on subcase (see stderr); manifest preserved; operator fixes and reruns /publish promote, OR follows the content-drift recovery in stderr |
| 52   | SR-5.4 | `git push origin <tag>` failed | npm has the release; commit on origin/main; tag push incomplete and GitHub release step not run; manifest preserved. Operator resolves the push issue and reruns `/publish promote` to finish both steps; completed steps are skipped. |
| 53   | SR-5.5 | GitHub release creation failed | npm has the release; origin has the commit and tag; manifest preserved. Operator fixes GitHub CLI/authentication or notes and reruns `/publish promote`; existing releases are skipped. Notes contain the prepared commit's version section and install pair; lookup/create target origin's validated github.com repository with `--repo` and `GH_HOST=github.com`; final versions use `--latest`, pre-releases use `--prerelease`, and creation uses `--verify-tag`. |
| 60   | SR-6.1 | registry did not surface new version within 10 minutes | release succeeded; propagation lag only; operator confirms with `npm view`, runs `bun install -g` + `clean_restart --server` manually from a terminal (not from a bot's session), then deletes the manifest. Do NOT rerun /publish promote. |
| 70   | SR-7.1 | `scripts/sanitize-global.sh` exited non-zero (belt-and-suspenders — sanitize itself also enforces exit 0 always) | release IS published; local global `package.json` may still contain bun-1.3.13 poison; manifest preserved; operator inspects `${BUN_INSTALL:-$HOME/.bun}/install/global/package.json`, removes empty-string and pre-existing `claude-slack-channel-bots` entries manually, then reruns `bun install -g` + `clean_restart --server` from a terminal (not from a bot's session), then deletes the manifest. Do NOT rerun /publish promote. |
| 71   | SR-7.3 | post-publish `bun install -g` failed | release IS published; dev box has no global install; manifest preserved; operator reruns `bun install -g` manually, then deletes the manifest. Do NOT rerun /publish promote. |
| 72   | SR-7.4 | post-publish verification failed (bin missing on PATH, resolved outside global prefix, package.json missing, or installed version stale) | release IS published; manifest preserved; operator follows the recovery in stderr; do NOT rerun /publish promote. |

Tool timeout during the registry poll (no exit code, no SR-X.Y block): apply exit-60 recovery only when the output shows `SR-6.1 (registry verification): polling npm` and the timeout occurred during that poll. That observed entry establishes that the commit, npm publish, tag and GitHub release steps completed before polling; `.publish-state.json` is preserved.

The operator then confirms visibility with `npm view claude-slack-channel-bots@<version> version`, runs `bun install -g claude-slack-channel-bots@<version>` + `claude-slack-channel-bots clean_restart --server` manually from a terminal (not from a bot's session), and deletes the manifest. The LLM reports the timeout and confirmed stage, then stops; it performs none of that recovery.

For an earlier or unknown-stage timeout, preserve `.publish-state.json` and report the last confirmed stage (or that it is unknown). The operator must first establish the GitHub release outcome in origin's validated github.com repository before choosing recovery; a timeout during `gh release view` or `gh release create`, or npm visibility alone, does not establish that the GitHub release exists. Do not delete the manifest, declare the release complete or rerun promote blindly.

SR-7.0 (pre-install shadow check) has no exit code of its own — it runs before the remove/install step and never fails the release. It resolves `claude-slack-channel-bots` on PATH as promote found it, and warns on stderr when that resolves outside the prefix promote is about to install into (a second bun global prefix, or a symlink farm pointing at a repo checkout). The warning carries the shared shadow report: the PATH entry, the symlink chain, the resolved path, the expected prefix, and the exact manual remediation. It only warns because aborting before the install would leave the host with the stale copy *and* no new install — strictly worse. Operator action: clear the shadowing install per the report's commands. If the shadowing copy still resolves on PATH after the install, SR-7.4 exits 72 with the same report, after the release has published (the version is on npm, the commit and tag are on origin), so that exit neither undoes nor blocks the release; the fix is still to remove the shadowing copy. An SR-7.0 warning on an otherwise-green run therefore means the new version did land and won PATH. The LLM relays the warning verbatim and keeps going; it must not run any of the remediation commands itself.

SR-7.4b (postinstall trust) has no exit code of its own — it runs after SR-7.4 verification succeeds and never fails the release. When the global manifest lacks the package's trust entry, the block attempts `bun pm -g trust claude-slack-channel-bots`; a refusal is tolerated.

It then checks the two files postinstall scaffolds: `config.json` under the state directory (`$SLACK_STATE_DIR`, default `~/.config/claude-slack-channel-bots`) and `~/.claude/slack-mcp.json`. The debugging-skill link is a convenience and is not checked.

If either file is missing, the block prints a stderr WARNING naming the missing files and one consequence per missing file, then exits 0 anyway. The release is published, tagged and verified; the missing skeletons need operator recovery.

Operator recovery:

Use Bun >=1.4.1 as required by [Prerequisites](../../../README.md#prerequisites), because the server refuses older runtimes.

Run `bun pm -g untrusted` and run `bun pm -g trust claude-slack-channel-bots` only if it lists the package. Trust is optional; the files on disk are the only pass criterion.

The `0 scripts ran … already trusted` exit 1 is harmless and never a rollback trigger.

If `config.json` or `~/.claude/slack-mcp.json` is missing, run:

```sh
(cd "${BUN_INSTALL:-$HOME/.bun}/install/global/node_modules/claude-slack-channel-bots" && bun run postinstall)
```

Re-check both files before proceeding. Both files present passes even if trust is unavailable or the global manifest has no trust entry.

Without `config.json`, `claude-slack-channel-bots start` dies with "missing prerequisite: config.json". Without `slack-mcp.json`, persona sessions using the default `mcp_config_path` cannot reach the server's MCP endpoint.

The LLM relays the warning verbatim and keeps going; it must not execute the recovery commands itself.

SR-7.5 (post-verify working-tree snapshot) has no exit code of its own — it runs after verification succeeds and never fails the release. The script snapshots which files are dirty at start, so it can distinguish promote-induced dirt from operator dirt. It reverts `package.json` / `bun.lock` only when they were clean at start and dirty after (promote-induced transitive-dep range drift), printing the success line only if that `git checkout` actually succeeded. `package.json` / `bun.lock` dirt that pre-existed promote is deliberately left untouched with a stderr NOTE, protecting intentional operator edits. Any other dirty file, or a revert that failed, gets a loud stderr warning. Every path still exits 0 (the release is already published, tagged, and verified); the operator decides whether the remaining dirt is load-bearing.

Backstop: `publish-promote.sh` also carries an EXIT trap that prints `SR-99.0 (uncaught)` when the script dies at an **unguarded** site — a `set -e` failure with no SR wrapper. It keeps the failing command's exit code rather than inventing one, and it never fires for the guarded exits in the table above, since every deliberate exit raises a one-way guard flag first. SR-99.0 and a per-step SR-X.Y diagnostic therefore never appear together, so an SR-99.0 on a partially-complete release (50–53, 60, 70–72) is not something you will see contradicting the specific recovery those codes describe. Recovery owner is the operator: relay the trap output verbatim so the unguarded site can be wrapped, and do not rerun.

The LLM's response on any non-zero exit is the same: relay the script's stderr verbatim, identify the recovery owner from the table above, and stop. The LLM is never the recovery owner.

## File pointers

- `scripts/publish-promote.sh` — push commit + publish + push tag + GitHub release + poll + sanitize + reinstall + verify
- `scripts/sanitize-global.sh` — SR-7.1 / SR-7.2 (invoked by `publish-promote.sh`; sunsets when bun ≥ 1.3.14 is universal)
- `.publish-state.json` — handoff manifest at repo root, consumed and deleted by this skill
