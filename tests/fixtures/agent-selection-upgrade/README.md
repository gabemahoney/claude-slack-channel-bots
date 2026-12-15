# Agent-selection historical upgrade fixtures

The consuming gate is `tests/upgrade-agent-selection.test.ts`. Normal tests read
these files without git, network access, an earlier checkout, or native agents.
`manifest.json` pins all fourteen historical byte files and names their producers.
It also pins each Bot's independent Conversation ID, incarnation, Thread Hybrid
Since, Thread Memory store ID, channel/root and original queued text.

| Tree | Historical production code |
| --- | --- |
| `bridge/` | `1589b218b305941fae4d461164bb1e05cd5791e9` (Epic 1 bridge) |
| `0.19.1/` | `2246c2ff7c94d4286ec93d7b5136ea6570b0e45c` (`v0.19.1`) |

Each contains `config.json`, `config.json.last-applied`,
`state/queue/{alpha,bravo}.jsonl`, `state/threads/{alpha,bravo}.jsonl` and
`state/thread-memory-seal.json`.
There are no credentials, transcripts or AD databases in the frozen trees.
The two original queues hold two accepted, unprepared interjections each; the
Thread Memory journals each hold a header and a saved mention join. Each seal
records the historical writer's clean shutdown, so upgrade and detection runs
must make no Slack posts. An earlier fixture draft omitted the seal and correctly
triggered a missing-seal warning; the clean-stop histories remove that unrelated
warning without suppressing production reporting.

## Production provenance

Generation loads `config.ts`, `shared-channels.ts`, `reload-review.ts`,
`reload-fingerprint.ts`, `delivery-queue.ts`, `thread-memory.ts` and
`thread-memory-seal.ts` from the
explicit historical source extraction. All source/config parsing and all
envelope/journal serialization use that extraction, never current builders.

Both histories start with omission-only input. The bridge generator then calls
the historical review observer, `beginReviewAttempt` and `commitReview` to
confirm `agent: "claude"` on both Bots. Its final raw source and applied
declarations both contain that field. Neither raw representation nor the
editable input in `0.19.1/` contains an Agent field. `createThreadMemory`,
`activate` and `saveJoins` write the header/join and set the authority's marker;
`createDeliveryQueue` and `accept` write the original accepted records.
`createThreadMemorySeal`, `loadAtStart` and `writeShutdown` write the seal after
the queue stops and Thread Memory quiesces, using the historical completed stores.

Deterministic inputs: wall clock `1700000000000`; keys `alpha`, `bravo`;
`CUPGRADE1`, `CUPGRADE2`; thread roots `1700000000.000001`,
`1700000000.000002`; sequential `historical-incarnation-N` and
`historical-thread-N` mint functions. In the isolated generation child only,
UUIDs count from `00000000-0000-4000-8000-000000000001`, and random bytes
are `0x6a`. The child restores both crypto spies. No maintenance timer is
started. The generation HOME is an explicit scratch input recorded in the
manifest; it is not an operator path. The seal's filesystem port supplies inode
`1` and mtime nanoseconds `1700000000000000000` during generation and consumption.
This represents the same files across scratch-directory copies: real inode/mtime
would change just from materialization. Size and SHA-256 still come from actual
file reads by the historical writer and current reader. These upgrade tests do
not test inode/mtime tampering detection.

## Reproduction

Actual generation used worktree
`/home/horde/projects/claude-slack-channel-bots-project/.worktrees/b.ptr/claude-slack-channel-bots-main`
at `b5c1f06df81827b181fdc5dcbc9415c8047a71a5`, with scratch root
`/tmp/sd.c51928134e18.brcpa26m`. Commands below use `WORKTREE` and `SCRATCH`
as placeholders for those paths (or new scratch paths for a comparison run):

```sh
git -C WORKTREE archive --output=SCRATCH/bridge.tar 1589b218b305941fae4d461164bb1e05cd5791e9 src package.json
tar -xf SCRATCH/bridge.tar -C SCRATCH/bridge-src
git -C WORKTREE archive --output=SCRATCH/old.tar 2246c2ff7c94d4286ec93d7b5136ea6570b0e45c src package.json
tar -xf SCRATCH/old.tar -C SCRATCH/old-src
bun WORKTREE/tests/test-helpers/agent-selection-upgrade.ts generate bridge SCRATCH/bridge-src SCRATCH/generated-clean
bun WORKTREE/tests/test-helpers/agent-selection-upgrade.ts generate 0.19.1 SCRATCH/old-src SCRATCH/generated-clean
```

Create the extraction directories first. The generation command refuses an
existing case directory and output beneath the repository. Its only child is
`runInFakeHome` with an explicit scratch HOME/state, an empty tool PATH, no
inherited environment, and a 30-second timeout. No dependency install was
needed. Copy only `generated-clean/bridge`, `generated-clean/0.19.1` and
`generated-clean/manifest.json` to this fixture directory after review. A normal test
never generates or replaces them. Reproduction under a different scratch path
changes only the generation-home input and the resulting authority path bytes;
journal hashes stay identical.

## Materialization and runtime evidence

The adapter first checks each hash and copies every historical byte file into
`h.root/historical-evidence`. It copies queues, Thread Memory and the seal into `h.stateDir`
unchanged. Editable config keeps its `~/` declarations. Historical authorities
store *resolved* identity paths despite the portable source, so the working
authority receives one literal byte substitution of the manifest's generation
HOME prefix with `h.home`. It is not parsed or serialized during that relocation;
the exact original is retained separately, and the consuming tests assert both
copies. No historical identity, choice, journal record, or review outcome is
fabricated by current serialization.

The harness creates runtime fake credentials and working/config directories
under its own home. Manifest Conversation IDs seed the existing AD row table:
`alpha` is live and `bravo` ended with saved history. Scratch transcripts are
created at runtime through the existing receipt helper. The production launch
client and delivery client read the same seeded Conversation. Successful
fresh/reuse spawns drop it; resume and CSCB-only restart preserve it.

After confirmation, working authority and delivery metadata may change. The
tests check identity and logical queue/Thread Memory contents, account for
delivery consumption and require exact per-Bot text/receipt sessions. They never
copy or re-accept historical work to make restoration pass. The partially
confirmed 0.19.1 progression is current-release state, not another old fixture.

## Contemporary merge adapter

The frozen histories above remain byte-for-byte provenance. `withAgentUpgradeDelivery` adds `agent_delivery: "typed"` only to contemporary scratch config/source/applied copies consumed by the merged required-delivery loader, preserving each original Agent omission or declaration. Original evidence, journals, identities and hashes remain unchanged. This adapter is test setup, not evidence of a published bridge accepting both schemas or an operator migration procedure.
