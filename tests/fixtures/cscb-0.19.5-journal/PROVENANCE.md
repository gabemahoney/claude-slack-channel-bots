# CSCB v0.19.5 journal reader (frozen fixture)

This directory holds the delivery-queue runtime of the released CSCB v0.19.5, unchanged, so
`tests/reaction-journal-compat.test.ts` can check that the journals the current server writes still
replay through that release (SR-9.2). It is data, not source: nothing in `src/` or the tests imports
it, `tsconfig.json` doesn't include it, and no header, import or line in it was changed.

## Source

- Repository: `gabemahoney/claude-slack-channel-bots`
- Tag: `v0.19.5`, annotated tag object `31e79caf23b2a7d51dce704234ff04d2acd41150`
- Release commit (the tag's target): `dd0db0001d3d5f242af086d054ce10b5371621d0`
- `package.json` there declares `"name": "claude-slack-channel-bots"`, `"version": "0.19.5"`.

## Contents

The release `package.json` and the queue's whole runtime import closure, at their release paths:

- `src/delivery-queue.ts`
- `src/atomic-write.ts`
- `src/durable-journal.ts`
- `src/delivery-constants.ts`
- `src/persona-identity.ts`
- `src/test-stall-attribution.ts`

Their other imports are type-only (`agent-director`, `./shared-channels.ts`, `./config.ts`), which
Bun erases when it loads the files, or node built-ins. `SHA256SUMS` lists each file's SHA-256.

## Extraction

In a clone of the repository that has the tag:

```sh
git cat-file -t 31e79caf23b2a7d51dce704234ff04d2acd41150   # tag
git rev-parse 'v0.19.5^{commit}'                            # dd0db0001d3d5f242af086d054ce10b5371621d0
git archive --format=tar --output=<tar> dd0db0001d3d5f242af086d054ce10b5371621d0 \
  package.json src/delivery-queue.ts src/atomic-write.ts src/durable-journal.ts \
  src/delivery-constants.ts src/persona-identity.ts src/test-stall-attribution.ts
tar -xf <tar> -C <empty directory>
sha256sum -c SHA256SUMS   # run in that directory, with this file's SHA256SUMS
```

Then copy the seven files here byte for byte.

## Use

The test checks every file against SHA-256 values pinned in the test itself, which are kept apart from
`SHA256SUMS`. It checks that this directory holds only these files and the two sidecars. Then it copies
the closure into a fresh temp directory and loads `src/delivery-queue.ts` there in a scratch-home Bun
child (`runInFakeHome` module mode: no PATH tools, `--no-install`, a bounded run).

The child gets only journals under the test's temp root. Nothing is installed, no package script
runs, and nothing uses the network, git, Docker or agent-director.

`tests/fixtures/main-delivery-queue/` is a different, older snapshot with its own tests. It isn't
this release.
