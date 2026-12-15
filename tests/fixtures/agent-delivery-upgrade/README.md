# Agent Delivery bridge upgrade evidence

Test 75 (`tests/integration/test-75-fmk-agent-delivery-upgrade.sh`, prerequisite
`test-1`) owns this fixture. It runs in one disposable `/ci` container in the
**Local** lane: exact npm packages and historical AD artifacts need network.
There are no model calls or `-fmk-real-` legs. Static checks do not qualify the
upgrade; the frozen RC and published bridge are still required.

The producer source is **9bd2f3af2d846b1ee0cc1f39a252632409052244**, the
0.19.4 release commit. 0.19.4 is the first agent_delivery bridge published to
npm; 0.19.3 was never published there. Its `src` is identical to bdff3b3e,
the commit the fixture was first generated from, and to the 0.19.3 release
commit 4695453c. Regenerating at 9bd2f3af reproduced every bridge file byte
for byte. Only the manifest's producer commit changed.

`PUBLISHED_BRIDGE_0194_IDENTITY` in the generator helper is the single bridge
identity. It was frozen from the published npm 0.19.4 tarball. It records that
file's npm integrity (sha512), SHA-256 and the producer commit. All 157
manifest source files match that tarball. Neither a development tree, latest
package, altered package version nor a skip may substitute for the published
0.19.4 package. Test 75 compares the registry integrity, downloaded tarball
integrity/digest and all 157 producer source-file hashes before running the
bridge. It fails closed if npm lacks 0.19.4 or serves a different file.

If publication uses another source commit, **regenerate every bridge output
and the complete manifest from that commit**, including expected identities,
hashes and these reproduction instructions. Revalidate package provenance.
Changing only a commit label or digest is forbidden, even for a small change.

## Layout and writers

```text
manifest.json                       producer/input/source/file hashes and expected Bots
bridge/config.json                  alpha=typed, bravo=busy_send, charlie has no key
bridge/config.json.last-applied     sole confirmed shared authority, revision 4
bridge/state/queue/alpha.jsonl      two retained interjections
bridge/state/queue/bravo.jsonl      two retained interjections
bridge/state/queue/charlie.jsonl    two retained interjections
```

`tests/test-helpers/agent-delivery-upgrade.ts` is the generator and read-only
fixture consumer. Generation imports all state writers from the explicitly
extracted historical source. It parses omission-only declarations, writes the
initial shared authority with `initialSharedChannelState` and
`serializeSharedChannelState`, and confirms the two values through
`createReviewObserver`, `beginReviewAttempt` and `commitReview`. The bridge's
`createDeliveryQueue/start/accept/stop` writes the queue bytes. Inputs have a
fixed clock, deterministic UUID/random-byte seams, three fixed keys and
distinct per-Bot messages, as recorded in the manifest.

The bridge's Thread Memory/seal readers and lifecycle writers also run:
`readAtStart/loadAtStart/activate/quiesce/writeShutdown/stop`. All three
channels use `all`, so there are no Thread Memory stores or seal files to
freeze. No inode/mtime substitution is needed or claimed; the portable
seal-stat technique is not used. This fixture proves queued work and
confirmed declarations, not historical Thread Memory joins.

There are no credentials, AD databases, native session IDs, transcripts,
models or tokens in the evidence. Native Conversations originate only at
runtime on real AD 0.18.8; the scenario measures their nonempty identities,
transcript paths and cleanly stopped processes before the joint install.

## Regeneration

Normal tests never regenerate. Use a fresh caller-owned scratch root and an
explicit source extraction. Do not use current builders to fabricate old
state. The following extraction uses only read-only `git show` operations;
replace `SCRATCH` and `REPO` with absolute paths and run from the assigned
worktree. Obtain `SCRATCH` with:

```sh
/home/horde/projects/sysadmin-project/box_admin_dev/box_admin_core/scratch-dir new
```

Save this as `SCRATCH/extract.py` and run `python3 SCRATCH/extract.py`:

```python
import pathlib, subprocess
REPO = '/absolute/path/to/claude-slack-channel-bots-main'
SCRATCH = pathlib.Path('/absolute/caller-owned/scratch')
COMMIT = '9bd2f3af2d846b1ee0cc1f39a252632409052244'
root = SCRATCH / 'bridge-source'
def show(path):
    return subprocess.run(['git', '-C', REPO, 'show', COMMIT + ':' + path],
                          check=True, capture_output=True).stdout
def extract(path):
    for name in show(path).decode().splitlines()[2:]:
        if not name:
            continue
        child = path + '/' + name.rstrip('/')
        if name.endswith('/'):
            extract(child)
        else:
            target = root / child
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(show(child))
extract('src')
(root / 'package.json').write_bytes(show('package.json'))
(root / 'SOURCE_COMMIT').write_text(COMMIT + '\n')
```

Save this explicit one-time command wrapper as `SCRATCH/regenerate.test.ts`:

```ts
import { test, expect } from 'bun:test'
import { mkdirSync } from 'node:fs'
import { runInFakeHome } from '/absolute/REPO/tests/test-helpers/fake-home-subprocess.ts'
test('explicit historical regeneration', () => {
  const root = '/absolute/caller-owned/scratch'
  const home = root + '/generator-home'
  mkdirSync(home, { recursive: true })
  const result = runInFakeHome({ home, tools: [], timeoutMs: 30_000,
    scriptPath: '/absolute/REPO/tests/test-helpers/agent-delivery-upgrade.ts',
    args: ['generate', root + '/bridge-source', root + '/generated'] })
  expect(result.observedHomedir).toBe(home)
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
})
```

Run the wrapper from the worktree so the host-safety preload loads:

```sh
/home/horde/projects/sysadmin-project/box_admin_dev/box_admin_core/scratch-dir test SCRATCH SLACK_STATE_DIR=SCRATCH/state bun test SCRATCH/regenerate.test.ts
```

The CLI itself uses another bounded `runInFakeHome` child with `tools=[]`,
scratch HOME/state and no ambient credentials or tool discovery. No AD,
tmux, native process, package installation or network runs during generation.
Before historical imports or output creation, it preflights the complete
output layout, manifest and producer HOME; existing files/directories and
existing or dangling symlinks are refused. The producer HOME and bridge tree
are created exclusively, as are the generator's config, initial record and
manifest files. Historical transaction writers may replace only files inside
that newly reserved tree. Copy only the complete
generated `bridge/` and `manifest.json` into this fixture after checking all
hashes; never copy either generator home. A different output directory changes
only the recorded scratch prefix and its dependent byte hashes; preserve that
new prefix in the new manifest and regenerate the complete tree together.
Using the original generation prefix and identical source/inputs reproduces
the captured bytes exactly.

The host contract checks are `tests/agent-delivery-upgrade.test.ts`. Run them
through the same scratch-dir test command, from the worktree. They check exact
original bytes, relocated current-reader acceptance, invalid hash/inventory,
overwrite/traversal/symlink/evidence-overlap refusal, generator manifest/HOME/
tree refusal with unchanged external sentinels, and the image adapter's early
host refusal. Upgrade-specific controls separately reject unproved collision
probes, replacement Launches and late extra take-ins/submissions for all three
Bots. Extracted exit-scanner controls check success/failure paths, each output
surface and missing/unsafe Slack argument metadata. They start no native AD or
server.

## Materialization and runtime boundary

The materializer verifies the whole manifest inventory and SHA-256 values
before writing anything. Destinations must be under a caller-owned scratch
root; symlink components, traversal, overwrites, non-scratch roots and overlap
between live state and preserved evidence are refused. It saves exact bytes in
`SCENARIO_ROOT/historical-evidence/`, then relocates **only** the manifest's
literal scratch-home prefix into `SCENARIO_ROOT/home`. Source config uses `~/`
paths, so its stored base64 remains unchanged; resolved identity paths in the
historical authority receive the declared prefix substitution. No current
authority/history builder rewrites it. `fixture-relocations.json` records this.

The thin container adapter `agent-delivery-upgrade-case.ts` checks the image
marker before loading any non-node module. In the installed bridge package,
it validates the materialized config/record and uses that bridge's actual
review/commit writers to apply runtime-only loopback port/MCP/timing settings.
`runtime-settings.json` records the settings and unchanged identities,
incarnations and channel choices. Original fixture evidence stays unchanged.
Fake credentials, work/config directories, installation and receipt evidence
all remain under `SCENARIO_ROOT`.

Test 75 downloads real 0.18.8 artifacts off PATH and verifies all three hashes
before execution. Its identity is the single frozen
`HISTORICAL_AGENT_DELIVERY_AD_RELEASE` constant, independent of `CI_AD_*` and
the RC overlay. The installer comes from that exact commit's
`skills/install-agent-director/install.sh`. Bridge package/client records retain
the exact dependency version, installed entry/package hashes, lock integrity
and registry source commit separately from the historical runtime identity.
Dynamically scoped
release bindings call the harness's real installer. The existing 0.10.0
bootstrap opens no store and launches no worker; it is never Conversation
evidence. Both installations then use the **same** store and scratch CSCB
package path. Bridge stop includes `--stop-bots`, authoritative stopped rows
and exited agent/pane processes; it snapshots state and backs up the store.

After replacing the package with `PACKAGE_TGZ`, the scenario compares package
bytes, privately installs the exact supplied RC client when an overlay is
present, restores the image release bindings and runs the real RC installer
and client provenance check. The later published run uses its published client
without an RC overlay. No committed pin/base/admission setting changes.

Alpha/bravo must genuinely resume their old native Conversations with their
own explicit delivery and `not_covered`/`covered` observations. Charlie alone
must have unique candidate-start refusal diagnostics, zero target CSCB AD
calls, no Slack/MCP service and an explicitly denied MCP initialization. Two
new interjections remain accepted without progress until real pending-to-apply
confirmation restores Charlie as Typed. Confirmation alone resumes its old
Conversation and drains those items FIFO with own-session receipts, no extra
take-in and no peer reconnect/relaunch. Process identity comes from contained
store/tmux metadata with recorded starts, never unpublished AD get fields.
Attempted calls are paired with the reused Test 74 outcome reader: plain
collision probes must be refused, and exactly one native resume has the own
explicit delivery. Historical queue receipt evidence is
retained separately and included when validating compacted history. Final
cleanup retains the standard no-server-tmux/no-include-finished/no-delete
oracles. After all three workers have stopped, the shared submission audit,
native transcript and cumulative receipt proof require exactly Alpha's 2+1,
Bravo's 2+0 and Charlie's 2+2 items, each once in its own historical session.
An early EXIT hook scans emitted output, hooks, transcripts, AD/shim diagnostics
and Slack argument metadata on success and failure, after teardown; intentional
credential/package inputs are excluded and raw tails stay suppressed. Pending
publication/RC provenance or network failure is setup FAIL,
never PASS or a skipped workload.

## Contemporary merge adapter

The historical package, manifest and preserved evidence above are unchanged. Current-reader helpers add `agent: "claude"` only to contemporary scratch declarations. The contained `candidate-agent` adapter preserves the bridge config/record bytes as evidence before adding that field to candidate config/source/applied copies; identity/incarnation, retired identities, choices and delivery omissions remain unchanged. These synthetic schema additions do not prove that the published 0.19.4 bridge accepts Agent selection, nor authorize an operator to hand-edit an adopted record. A combined production bridge/order still needs verification.
