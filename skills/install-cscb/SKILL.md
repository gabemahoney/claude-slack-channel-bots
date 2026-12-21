---
name: install-cscb
description: Diagnose the system-installed agent-director with bun run install-check. Relay Phase 1 and Agent Delivery notes distinctly; name the coordinated current CSCB/AD 0.22.0-rc.2 installation and downgrade procedures. Run no installer or client install.
version: 1.0.0
license: MIT
user-invocable: true
argument-hint: "(no arguments)"
allowed-tools: [Bash, Read]
---

# /install-cscb

Diagnose a broken or missing `agent-director` system install so
`claude-slack-channel-bots` (CSCB) can boot. This skill is the interactive
counterpart to the diagnostic `bun run install-check` script — same shared
check module, but with a guided diagnosis for each failure class. For an
install that is missing, too old or below either CSCB floor, the skill
points to the maintained current joint procedure instead of running anything.

## When to invoke

Invoke this skill when CSCB's startup gate emits one of these class labels
in `~/.config/claude-slack-channel-bots/startup-errors.log`:

- `ad-system-install-not-found`
- `ad-system-install-too-old`
- `ad-system-install-unreachable`

The gate appends a pointer to this skill on those three classes. Other
failure classes (`ad-below-phase1-floor`, `ad-bun-version-too-old`, `cscb-bun-version-too-old`,
`ad-shim-*`, `ad-same-user`, `ad-version-floor-unreadable`) are NOT
remediated by this skill — see the "Startup errors" section of `docs/troubleshooting.md` for
those.

## This release and agent-director 0.22.0-rc.2

Tell the user before Step 1: this CSCB release and agent-director 0.22.0-rc.2
are installed, and rolled back, together, through [Upgrading to per-Bot Agent Delivery](../../docs/migration.md#upgrading-to-per-bot-agent-delivery)
and [Downgrading to an earlier release](../../docs/migration.md#downgrading-to-an-earlier-release).
Every agent on the host and every long-running agent-director process/caller
is stopped before either binary change and started again after it, with only
compatible callers restored. This skill links those procedures without repeating them.

Some diagnostics still print the retained sections "Switching over to
agent-director Phase 1" and "The publishing host". Those are historical or
preparation pointers leading to the current procedure; their 0.12.0
installer does not install the current pair.

The agent-director client CSCB pins is `agent-director@0.22.0-rc.2`, a published
release candidate installed with CSCB as its npm dependency. This skill runs no client
install and names no package-manager command for it: the client changes
only with CSCB itself.

## Step 1 — Run the shared check

Use Bun >=1.4.1 as required by the package's
[Prerequisites](../../README.md#prerequisites), because the server checks its
runtime separately from this agent-director diagnostic.

From the CSCB project root, run:

```sh
bun run install-check
```

This is the same command you can run directly from the shell. It calls
the shared check module (`src/install-check.ts`) which is also what this
skill drives internally on every iteration.

Read the output carefully:

- **Exit 0 + "OK", with no `note:` line**: agent-director is satisfied.
  Print the resolved binary path, the detected version and the client's
  minimum (the `floor:` line) from the success output, then go to Step 5.
  This skill has nothing more to fix.

- **Exit 0 + "OK", with a `note:` line**: print the same success
  fields, then relay the note to the user exactly as printed after the
  `note:` label. Identify it by its actual distinguishing text:
  1. **Phase 1 note:** contains `CSCB's Phase 1 floor 0.12.0` and
     `the server refuses to start on it until agent-director Phase 1 is installed`.
     Its printed destination is "Switching over to agent-director Phase 1".
     The client-admitted development placeholder `0.0.0-dev` takes this
     branch; ordinary releases below the client's minimum fail instead.
     Explain that this retained pointer leads onward to the current
     [Upgrading to per-Bot Agent Delivery](../../docs/migration.md#upgrading-to-per-bot-agent-delivery).
  2. **Agent Delivery note:** contains `below CSCB's Agent Delivery floor`
     and `this CSCB release requires agent-director 0.19.0 or later for Agent Delivery`.
     Its destination is [Upgrading to per-Bot Agent Delivery](../../docs/migration.md#upgrading-to-per-bot-agent-delivery).
     Ordinary 0.18.8 takes this branch, not the Phase 1 branch.
  Neither note admits server start. Offer no command and run nothing for
  either; end the loop and go to Step 5. For unknown note text, keep it
  visible for diagnosis, classify neither known branch and do not claim
  server readiness; run nothing and end. Exit 0 or `note:` alone never
  selects a note's meaning.

- **Exit non-zero**: identify the class label on stderr (one of
  `ad-system-install-not-found`, `ad-system-install-too-old`,
  `ad-system-install-unreachable`, `ad-version-floor-unreadable`) and
  branch on it as documented below.

## Step 2 — Identify the user's platform

Detect the platform via `uname -sm`. CSCB supports two platforms:

- **linux-x64** — `Linux x86_64`
- **darwin-arm64** — `Darwin arm64` (Apple Silicon Mac)

Any other platform is unsupported by `agent-director` itself and the
skill cannot proceed; surface the platform mismatch to the user and
exit non-zero.

## Step 3 — Branch on the class label

### `ad-system-install-not-found` — agent-director missing

Show the user the locations the stderr block says were checked. Explain
that its printed "The publishing host" / "Switching over to agent-director
Phase 1" pointer now leads to the maintained current procedure:
[Upgrading to per-Bot Agent Delivery](../../docs/migration.md#upgrading-to-per-bot-agent-delivery).

A fresh/publishing host with no install uses that procedure's fresh-host
branch. On a bot host after a startup refusal, the binary may only be
missing from the bot server's launcher HOME or PATH while the store and
workers remain live. First locate the existing install as the workers'
user in the bot server's launcher environment; never classify it as fresh
from this error alone. Preserve the current procedure's stopped-caller
and store checks.

Offer no command and run nothing for this class. Exit without returning
to Step 1; the user re-invokes the skill after following the procedure.

### `ad-system-install-too-old` — agent-director below the client's minimum

Show the user the detected version and the required version from the
stderr block, and the binary path.

Then tell the user:

> agent-director is installed but at version `<detected>`, below the
> required version `<required>`. agent-director comes onto this host with
> this CSCB release by following the docs/migration.md section
> "Upgrading to per-Bot Agent Delivery".

Offer no command and run nothing for this class, and do not ask whether
to run one: the runbook's `state.db` backup and its `serve` restarts must
come with the install, so agent-director changes on this host only
through that runbook. Exit without returning to Step 1; the user
re-invokes the skill after completing the runbook.

### `ad-system-install-unreachable` — exhaustive reason switch

The stderr block carries an `err.reason` value verbatim. Branch on it
explicitly — every reason has a named branch, no `default:`-only
fallthrough. Each branch below starts with a read-only diagnosis. Past
that, the skill changes nothing on the host except the executable bit in
reason 1: every other fix to the host's agent-director goes through the
docs/migration.md section "Upgrading to per-Bot Agent Delivery".

1. **`not-executable`** — the agent-director file exists but lacks the
   executable bit. Show the user the binary path from the stderr block
   and suggest:
   ```sh
   chmod +x <binary_path>
   ```
   Re-run Step 1. If the bit cannot be set, point the user to the docs/migration.md
   section "Upgrading to per-Bot Agent Delivery" and exit.

2. **`not-a-regular-file`** — the path resolved by `resolveSystemBinary()`
   is a directory, broken symlink, or other non-file. Recommend
   inspection (`ls -la <binary_path>`), then point the user to the docs/migration.md
   section "Upgrading to per-Bot Agent Delivery" and exit.

3. **`probe-timeout`** — `agent-director version` did not return within
   the probe window. Likely the binary is hanging on startup
   (corrupted, mismatched architecture, missing shared library).
   Recommend a manual `<binary_path> version` invocation to confirm,
   then point the user to the docs/migration.md section "Upgrading to per-Bot Agent Delivery" and exit.

4. **`probe-nonzero-exit`** — `agent-director version` exited with a
   non-zero code. The stderr block surfaces `exitCode` and any
   `diagnostic` from AD. Show the user the values and recommend a
   manual reproduction (`<binary_path> version`), then point the user to
   the docs/migration.md section "Upgrading to per-Bot Agent Delivery" and
   exit.

5. **`probe-killed-by-signal`** — `agent-director version` was killed
   by a signal (SIGSEGV, SIGBUS, etc.). The stderr block surfaces
   `signal`. The binary is likely corrupted or built for a different
   architecture. Show the user the signal and the platform from Step 2,
   then point the user to the docs/migration.md section "Upgrading to per-Bot Agent Delivery" and exit.

6. **`unparseable-version`** — `agent-director version` returned but
   the output could not be parsed as semver. The stderr's `diagnostic`
   field carries the raw output. Likely the installed binary is a
   development build that reports a version such as `dev`. Show the user
   the raw output, then point the user to the docs/migration.md section "Upgrading to per-Bot Agent Delivery" and exit.

7. **`spawn-failed`** — the OS rejected the spawn before the subprocess
   ran (ENOENT after stat succeeded, EACCES, EPERM, etc.). The stderr's
   `diagnostic` field carries the underlying OS error. Recommend
   checking filesystem permissions (`ls -la <binary_path>`), then point
   the user to the docs/migration.md section "Upgrading to per-Bot Agent Delivery" and exit.

8. **`other`** — an unexpected failure mode AD's `resolveSystemBinary()`
   could not classify. Print the raw underlying error message from
   `detail.underlying` (or `diagnostic`), point the user to the docs/migration.md
   section "Upgrading to per-Bot Agent Delivery", and direct the
   user to file a bug against `agent-director`:
   <https://github.com/gabemahoney/agent-director/issues>

   This is the only branch that recommends bug-filing.

### `ad-version-floor-unreadable` — corrupt agent-director npm package

This class is NOT a system-install problem — it indicates the
`node_modules/agent-director/dist/version-floor.json` file is missing,
malformed, or lacks `.min_binary_version`. The skill cannot walk the
user through fixing the agent-director npm package.

Tell the user:

> The agent-director npm package installed with CSCB, the client CSCB
> pins at `agent-director@0.22.0-rc.2`, could not be read.
> Check the agent-director npm package installed with CSCB; see the docs/migration.md
> section "Upgrading to per-Bot Agent Delivery".

Then exit. Do NOT loop on this class — the user must manually verify
the AD package is intact before re-invoking the skill.

## Step 4 — Loop or exit

The skill loops only after reason 1 of `ad-system-install-unreachable`
(`not-executable`): once the user has set the executable bit, re-run
Step 1. It keeps looping until the check passes (print the success output,
relay its note if it carries one as Step 1 says, and go to Step 5) or the
user declines to proceed (exit non-zero with a one-line summary).

A pass whose output carries a `note:` line ends the loop too: follow
Step 1's Phase 1 versus Agent Delivery distinction, relay the note as
printed and its applicable pointer, say it does not admit server start,
and run nothing for it. Leave unknown note text visible without guessing.

All other failures end the skill instead of looping:
`ad-system-install-not-found` and `ad-system-install-too-old` (the user
follows the docs/migration.md runbook, then re-invokes the skill), reasons 2 to 8 of
`ad-system-install-unreachable` (the user follows the docs/migration.md runbook or
files the bug, then re-invokes the skill) and
`ad-version-floor-unreadable` (the user checks the npm package, then
re-invokes the skill).

## Step 5 — Next steps

On a pass whose output carries a `note:` line, relay it and use Step 1's
matching pointer: Phase 1 retains its historical pointer leading onward to
the current procedure; Agent Delivery points directly to that procedure.
Neither permits server start. Unknown text requires diagnosis, not a
readiness claim. End here with no action for the note.

On a pass with no `note:` line, the binary meets the host version checks.
This does not prove covered-delivery support; see [delivery compatibility](../../docs/agent-director.md#delivery-and-reconnect-compatibility).
Once the server is running, `agent-director list --label service=cscb`
lists its persona instances, named `cscb_<key>` after each persona's key.

- To add or change personas, run the setup wizard
  (`/setup-slack-channel-bots`). It can create and configure each persona's
  Slack app from the manifest with an app configuration token, with manual
  creation as fallback. Configuration and refresh tokens go only into the
  wizard's no-echo terminal command, never into the chat.
- If a persona still does not come up after the server starts, the
  cause is in the server log, not in the agent-director install. Use
  the `debug-slack-channel-bots` skill.

## Notes

- This skill runs nothing on the host's agent-director but `chmod +x`
  (reason 1 of `ad-system-install-unreachable`) and offers no command
  that changes it: agent-director comes onto the host, or changes there,
  only through [Upgrading to per-Bot Agent Delivery](../../docs/migration.md#upgrading-to-per-bot-agent-delivery),
  and goes back through [Downgrading to an earlier release](../../docs/migration.md#downgrading-to-an-earlier-release).
- This skill runs no install of the agent-director client. The client,
  `agent-director@0.22.0-rc.2`, comes installed with CSCB.
- This skill does not touch the persona configuration
  (`~/.config/claude-slack-channel-bots/config.json`), the persona credentials
  files or the reload files beside the configuration. It only acts on
  the system-wide `agent-director` install.
- The skill is callable repeatedly; each invocation re-runs Step 1
  from a clean state.
