# User ask — bounded Docker context diagnostic exception (PROPOSED, NOT RUN)

## Applicable rule

`AGENTS.md` (sha256 9623ca0c…, lines 12-14):

> - Agents MUST inspect Docker containers/images through `bun scripts/safe-docker-inspect.ts docker inspect NAME`, `bun scripts/safe-docker-inspect.ts docker container inspect NAME`, or `bun scripts/safe-docker-inspect.ts docker image inspect NAME`.
> - Never run raw Docker inspection through a tool, direct pipe or log, including with `--format`. Use only the wrapper's supported projections.
> - Wrapper errors fail closed: stop the inspection; never fall back to raw inspection.

`docs/testing-guide.md` (sha256 9814f812…), line 1700: "Agents MUST use the
private inspection wrapper for Docker diagnostics…", and line 1708: "Other
formats, global Docker options and unsupported commands are refused before
spawning Docker. Never bypass it with raw inspection through a tool, pipe or
log, even with `--format`; on failure, stop inspection rather than fall back."

The wrapper has no context projection, so `docker context inspect --format …`
is a Docker diagnostic the guide does not support. Only you can grant an
exception. Nothing has been run. No rule found in this bounded reading demands
the old absolute administrative form.

## What is asked

Permission for MI to run, on test2 only, after the prerequisites below, at most
one pre/post pair per required class (the 4 `required_observation_classes` in
lane-plan.json: native_base, ci_direct, heavy_direct, heavy_base_builder) of:

```
V1 = [<DOCKER_CLIENT_PATH>, "context", "show"]
V2 = [<DOCKER_CLIENT_PATH>, "context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"]
```

- Ceiling 16 calls (4 classes x pre/post x V1,V2), usable only when the
  prerequisites below hold for every required class. No retry; any failure
  STOPs.
- Each call: 2 s deadline, 4096 bytes per pipe, stdin /dev/null, no shell.
- cwd and environment: the exact Source class tuple is NOT only PATH, HOME,
  TMPDIR. lane-plan.json records the variants: the CI shard context adds
  CODEX_TEST_MODEL and the variable named by CODEX_HOST_CONFIG_KEYS_ENV
  (ci-run.ts:12420-12421); heavy `docker create` adds the same two
  (real-agent-matrix.ts:623-625); the heavy base builder adds CSCB_AD_SRC_DIR
  (real-agent-matrix.ts:622) and its inner build adds GH_TOKEN
  (ci-base-build.sh:206); TMPDIR is ROOT/tmp or a runtime-allocated heavy
  stage, and the CI cwd is derived from the loaded module (ci-run.ts:316).
- A diagnostic with only {PATH, HOME, TMPDIR} (the run's own values, cwd
  ROOT/tree) is permitted for a class ONLY IF Root first shows, from the
  installed client version's own semantics, that every omitted name and the
  dynamic stage/cwd differences cannot change context or endpoint selection.
  Otherwise there is no call and no coverage claim for that class. No
  invented clean environment, no change to the native run's environment, and
  no credential or model/config value is passed, printed or serialized; no
  DOCKER_HOST/DOCKER_CONTEXT/DOCKER_CONFIG/--context/-H is added.
- Output is parsed privately into fixed classes only: context name matches
  `[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}`; endpoint is a JSON string equal to
  `unix://<socket path from sysadmin fact 5>` → LOCAL_MATCH, else OTHER.
  Raw stdout/stderr, environment and config are never published.
- No `docker info`, version, ping, HTTP, daemon connect, config/env dump or
  new daemon query. Product container/image inspection stays on the wrapper
  with no fallback.

## Prerequisites before any call (none met yet)

1. Installed client identity and version (sysadmin facts 3) are current.
2. Root establishes, for that exact version, that `context show` and
   `context inspect` read client metadata only and do not contact a daemon.
   Root does not claim this is always true; unknown means no call.
3. Root establishes, for that version, the class-equivalence condition above
   for each class it wants to cover; unknown means no call for that class.
4. The static Source audit maps every Docker path to the inventory classes
   (lane-plan.json `audited_modules`, source-pins.json). Still pending, and
   required before any call: Bun `import.meta.dir` symlink/realpath
   behaviour, ROOT/tree content equal to the pin and actually loaded, Bun
   TMPDIR and undefined-env handling, runtime branch selection, and client
   endpoint semantics. A newly discovered class STOPs this ask.
5. Actual run tuple (ROOT, tree, stage, PATH, HOME) is bound by admitted
   preparation; class equivalence is not assumed.
6. MI admits the exact final argv arrays with real paths filled in.

`ci_base_builder` gets no call: Root accepted the fixed static proof
(lane-plan.json `static_exclusion`) that under the unchanged projection
CSCB_AD_SRC_DIR is absent and checkBaseBuildPrerequisites refuses
(ci-run.ts:10445-10446, 10515-10516) before the base-build step. A required
base found absent is a preparation failure, not an override.
`heavy_base_builder` stays in the ceiling because Bun undefined-env semantics
are pending.

This exception is explicit and NOT granted. It changes no guide text and adds
no selector. Product container/image inspection stays on the wrapper.

## Static checks available now (stdout only)

```
python3 -I -S -B <packet>/collector.py --check
python3 -I -S -B <packet>/check-collector.py
python3 -I -S -B <packet>/qualification-records.py --self-check
```
Member hashes: `SHA256SUMS` and `manifest.json`. `collector.py --capture`
stays HELD.
