# R60 installed-client semantics PLAN (no facts; actual version unknown)

Every item is UNESTABLISHED. Root owns each one. Sysadmin supplies only the
finite current facts already relayed (R59 sysadmin-facts.md items 1-6); no
owner is asked to fill semantics or to prove universal or future negatives.
No browsing, fetch, Docker query, binary probe or private config read was
done for this plan. Candidate locations below are names to investigate later
in the exact version's primary source; they are not certified facts.

## Evidence Root needs, per item

S1 Client binding — UNESTABLISHED. A finite package-record correspondence
for sysadmin fact 3: the installed package's recorded digest for the
resolved client file equals fact 3's sha256, plus that exact version's
source package and patch mapping, which S2-S10 then read. This is not a
reproducible-build claim, and no universal "no wrapper anywhere" promise is
asked of anyone; Root does the semantics work itself and no owner is asked
to implement it. Output: package, version, recorded file digest equal to
fact 3's sha256, source package and version, patch list.

S2 Daemon-free, read-only operations — UNESTABLISHED. For that version's
source, trace from process entry to the `context show` and `context inspect`
handlers every file, socket and network operation, and show that neither
opens a daemon connection or socket, performs any network I/O, or writes
files. Building an API-client object that is never used to connect is not
itself a failure; the requirement is the absence of the connection, I/O and
writes.
Candidates: `cmd/docker/docker.go` (entry, plugin dispatch, hooks),
`cli/command/cli.go` (`Initialize`, API client creation, current-context
resolution), `cli/command/context/show.go`, `cli/command/context/inspect.go`,
`cli/context/store/` (metadata store reads).

S3 Selection precedence — UNESTABLISHED. Exact order among `--context`, `-H`,
DOCKER_HOST, DOCKER_CONTEXT, config `currentContext` and the default context;
what `context show` prints and which context `context inspect` with no name
inspects. Candidates: `cli/command/cli.go` (context name resolution),
`cli/flags/`.

S4 HOME and config — UNESTABLISHED. How the config directory is derived
(DOCKER_CONFIG, HOME, user database fallback), behaviour with a missing or
unreadable config, and where context metadata lives. Candidates:
`cli/config/config.go` (`Dir`, `Load`), homedir helpers.

S5 Finite environment read set — UNESTABLISHED. The complete set of variable
names that revision reads on these paths (including DOCKER_*, OTEL_* or
similar, and any CLI hint or feature variables), to show CODEX_TEST_MODEL,
the CODEX_HOST_CONFIG_KEYS_ENV variable, CSCB_AD_SRC_DIR and GH_TOKEN cannot
affect context or endpoint selection. Candidate: repository-wide `Getenv`
and `LookupEnv` sites reachable from S2's trace.

S6 PATH, cwd and TMPDIR — UNESTABLISHED. Whether PATH (plugin or helper
lookup), cwd (relative paths) or TMPDIR (temporary files) can change
selection, output or side effects for these two commands, so the four class
tuples (ROOT/tmp versus fresh heavy stage, literal tree versus
import.meta.dir-derived cwd) are equivalent for this purpose. Candidates:
`cli-plugins/manager/`, `cli/config/credentials/` (helper lookup).

S7 Side effects at startup — UNESTABLISHED. Plugin scanning, hooks,
telemetry or metrics export, update or hint checks, and whether any of them
can open a socket or network connection on these commands. Candidates:
`cmd/docker/docker.go`, `cli/command/telemetry*.go`, `cli-plugins/hooks/`.

S8 Output format — UNESTABLISHED. That V1 prints the name plus exactly one
newline and V2's `{{json ...}}` template prints one JSON string plus one
newline, with nothing on stderr on success (no deprecation or hint lines).
The capsule parses strictly; a different format stops, it is never relaxed
silently. Candidates: `cli/command/formatter/`, `templates/`.

S9 Exit status and errors — UNESTABLISHED. Exit codes and stderr for a
missing context, unreadable metadata or an absent daemon, to confirm none of
them is a success path.

S10 Endpoint representation — UNESTABLISHED. How `.Endpoints.docker.Host` is
stored and rendered for a socket context (normalisation, `unix://` prefix,
symlinks), so exact equality with `unix://<fact 5 socket path>` is the right
test.

## Temporal scope Q-T (proposal, not a semantics fact)

The capsule's proposed observation scope is one 16-call qualification pass
before native work (CONTRACT section 4). S1-S10 answer what the two
commands read and print; none of them can extend that scope to the native
run. MI must confirm Q-T before any release. The private Source-tuple
anchor (CONTRACT section 3) carries the exact cwd, HOME, PATH and TMPDIR the
calls use; S4-S6 decide whether those values are relevant, and the anchor's
origin stays GAP-A1.

## Use of the results

A class gets calls only when S1-S10 are established for the exact version
and S5/S6 prove its tuple differences irrelevant; otherwise no call and no
coverage claim for that class. Results become a reviewed Root record whose
reference enters the release trust anchor as `semantics_review`. No clean
environment is invented and no native selector is added or removed.
