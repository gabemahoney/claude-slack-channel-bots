# 0.19.5 release fixture

`tests/release-0195-compat.test.ts` owns this fixture. It freezes the parts of
the published 0.19.5 release that two proofs need:

- **Upgrade:** this release reads an authority that 0.19.5 adopted, unchanged.
- **Downgrade:** 0.19.5's own loader reads the configuration that the
  runbook's "going back to 0.19.5" edit produces.

Tests read these files and nothing else. None reads a git tag, git history,
npm or the network, and none runs `generate.ts`.

## Provenance

- **Release:** 0.19.5, tag `v0.19.5`, release commit
  **dd0db0001d3d5f242af086d054ce10b5371621d0**.
- **npm package:** `claude-slack-channel-bots@0.19.5`.
  - Integrity: `sha512-5R/m+AcnYkScFsK3imNBbgQ1I469l1dc0Ht23MGIMooprG7/seW6LNFwg60b4Ai+e5Otb0sZK4XGlrCd0ckAlw==`
  - Shasum: `dd254f87813260656823a57e4f75718facb46557`
  - Tarball SHA-256: `afdc9d85105ce21466f16c46b9ab3538266e145a71365b9b1a043c2d34ab387e`

  The tarball matched the registry's integrity and shasum. All 184 of its
  files are byte-identical to the release commit.
- **`loader/`:** the release commit's `src/config.ts`, `src/json-position.ts`
  and `src/persona-identity.ts`, byte for byte. Together they are the whole of
  `config.ts`'s imports.

  The manifest records each file's SHA-256, git blob ID and size;
  `git ls-tree v0.19.5 src/<file>` prints the same blob ID. The manifest's
  `sourceFiles` holds the SHA-256 of every file in the commit's `src/`.
- **`authority/`:** written by 0.19.5's own writers. `generate.ts` ran them
  from an extraction of the release commit. Regeneration has reproduced both
  files byte for byte.

If any of this must change, **regenerate every output and the whole
manifest**, then update the pins in the test. Changing only a label or a
digest is forbidden. The manifest pins `generate.ts`'s own SHA-256, so any edit
to the generator also means regenerating.

## Layout and writers

```text
manifest.json                       release and npm identity, inputs, Bots, every file's hash, 0.19.5's src hashes
generate.ts                         the one-time generator; tests never run it
loader/config.ts                    0.19.5's loader
loader/json-position.ts             imported by config.ts
loader/persona-identity.ts          imported by config.ts
authority/config.json               alpha typed; bravo busy_send + after_turn; charlie busy_send + next_step
authority/config.json.last-applied  0.19.5's confirmed shared authority, revision 4
```

`generate.ts` imports every 0.19.5 module from the extraction and nothing of
the current release. Its steps:

1. Validate the initial configuration with `parsePersonaConfigBytes`.
2. Write the initial authority with `initialSharedChannelState` and
   `serializeSharedChannelState`.
3. Open it with `createSharedChannelAuthority`.
4. Confirm one review, in which bravo adds `busy_send_timing: "after_turn"`,
   through `createReviewObserver`, `beginReviewAttempt` and `commitReview`.
5. Write `config.json` last.

**Inputs:**

- a fixed clock, `1700000000000`;
- incarnations `release-0195-incarnation-1` to `-3`, minted in order;
- every channel set to `all`;
- the generation home `/nonexistent/cscb-0.19.5-home`, which must not exist,
  so no machine path can reach a record.

**Self-check:** the generator reads its output back with 0.19.5's
`parseSharedChannelState`, `sharedAppliedConfig` and `parsePersonaConfigBytes`.
It refuses output that names a machine path: the temp folder, `HOME`, the
source or output root, `/run/`, `/tmp/` or `/home/`.

The fixture holds no credentials, tokens, queues, Thread Memory, AD state or
session IDs.

## Regeneration

Normal tests never regenerate. Use a new caller-owned scratch folder under
`$TMPDIR` (`SCRATCH` below) and run everything from the worktree.

1. Extract the release commit with read-only git commands. Save this as
   `SCRATCH/extract.py` and run
   `python3 -I SCRATCH/extract.py REPO dd0db0001d3d5f242af086d054ce10b5371621d0 SCRATCH/source`:

   ```python
   import pathlib, subprocess, sys
   repo, commit, out = sys.argv[1], sys.argv[2], pathlib.Path(sys.argv[3])
   out.mkdir()
   def git(*args):
       return subprocess.run(['git', '-C', repo, *args], check=True, capture_output=True).stdout
   for entry in git('ls-tree', '-r', '-z', commit, '--', 'src').split(b'\0'):
       if not entry:
           continue
       meta, path = entry.split(b'\t', 1)
       mode, kind, obj = meta.split(b' ')
       if kind != b'blob' or mode not in (b'100644', b'100755'):
           raise SystemExit(f'unexpected tree entry {entry!r}')
       target = out / path.decode()
       target.parent.mkdir(parents=True, exist_ok=True)
       target.write_bytes(git('cat-file', 'blob', obj.decode()))
   (out / 'package.json').write_bytes(git('show', f'{commit}:package.json'))
   (out / 'SOURCE_COMMIT').write_text(commit + '\n')
   ```

2. Link the worktree's `node_modules` into `SCRATCH/source/`. The 0.19.5
   `dependencies` block is the same as this release's.
3. Run the generator with a scratch `HOME` and `SLACK_STATE_DIR` and no
   credentials in the environment. For example:

   ```sh
   /home/horde/projects/sysadmin-project/box_admin_dev/box_admin_core/scratch-dir test SCRATCH SLACK_STATE_DIR=SCRATCH/state bun tests/fixtures/release-0.19.5/generate.ts SCRATCH/source SCRATCH/out
   ```

   The output folder must not exist yet.
4. Compare `SCRATCH/out/` with this folder. With unchanged inputs, `loader/`,
   `authority/` and `manifest.json` match byte for byte. After an intended
   change, copy all three, never part of them, and update `PINNED_SHA256` in
   the test.

## What it proves, and what it does not

**Upgrade.** This release reads 0.19.5's record and `config.json` unchanged.
Every Bot is held for its missing `agent`, with its incarnation kept. Once
`agent: "claude"` is added, the Bots are served with the delivery, timing,
model, effort and reaction-notice settings 0.19.5 confirmed.

**Downgrade.** The loader here is 0.19.5's own. So the test shows that:

- the runbook's edit gives a file 0.19.5 accepts, serving each remaining Bot
  with its `agent_delivery` and `busy_send_timing`;
- skipping any one step gives a file this release confirms but 0.19.5 rejects.

**Not proved.** The fixture freezes only the loader. 0.19.5's record reader
(`shared-channels.ts` and its imports) is not here, so no test reads a record
this release writes with 0.19.5's reader. Nor does anything here cover
queues, Thread Memory, agent-director or runtime behaviour.
