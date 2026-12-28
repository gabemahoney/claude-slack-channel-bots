# test2 check map

Generated from the retained scratch evidence. Every old check ID below runs in `tests/test2-acceptance.test.ts`; each ID is one bun test named `<runner> <id>`.

Paths are relative to `tests/release-acceptance/test2/`. `B` is the retained scratch folder named in the old evidence column.

## r66-check-fakes

- Behaviour: Connected fakes for the R66 kit: kind OWN_CONNECTED_FAKES_NOT_ADMISSION, every case ok, failed=0 and violations=0 (the audit violation count), exit 0, empty stderr.
- New command: `python3 -I -S -B M-native-recovery-a53d8130-r66/check-fakes.py`
- Old command: `/usr/bin/python3 -I -S -B B/M-native-recovery-a53d8130-r66/check-fakes.py`
- Old evidence: `B/r66-root-repair-checks/python-fakes/stdout`
- Paths: `M-native-recovery-a53d8130-r66/check-fakes.py`
- IDs (37):

  - `F16`
  - `F17`
  - `F18`
  - `F19`
  - `F20`
  - `F6`
  - `F7`
  - `F8`
  - `F9`
  - `F10`
  - `F10-TEL`
  - `F10-CAP`
  - `F10-XTRA`
  - `F10-HOME`
  - `F11`
  - `F12`
  - `F13`
  - `F14`
  - `F15`
  - `F5`
  - `F21`
  - `F22`
  - `F23`
  - `F24`
  - `F26`
  - `F27`
  - `F28`
  - `F29`
  - `ATTEST-PY`
  - `F31`
  - `AUTH`
  - `S1-OWNER`
  - `S3-IDENTITY`
  - `B2-FORWARD`
  - `B2-CLI`
  - `B2-BRIDGE`
  - `B2-RECOVERY`

## r66-check-adapter

- Behaviour: TS adapter controls over native-api.ts and the sealed authority: every case ok, mirror_error null, violations=0 and violation_list=[], exit 0, empty stderr.
- New command: `bun --no-env-file --config=/dev/null M-native-recovery-a53d8130-r66/check-adapter.ts <evidence-dir> <r66-check-fakes stdout file>`
- Old command: `bun --no-env-file --config=/dev/null B/.../check-adapter.ts EVIDENCE FAKES_STDOUT`
- Old evidence: `B/r66-root-repair-checks/ts-adapter/stdout`
- Paths: `M-native-recovery-a53d8130-r66/check-adapter.ts`, `M-native-recovery-a53d8130-r66/native-api.ts`, `M-native-recovery-a53d8130-r66/sealed-authority.generated.ts`
- IDs (22):

  - `MIRROR`
  - `F1`
  - `F2`
  - `F3`
  - `F1-F3+`
  - `F4`
  - `F26-ts`
  - `F30`
  - `F16-ts`
  - `F25`
  - `F25-parse`
  - `ATTEST-X`
  - `SEALED-GEN`
  - `SEALED-PARITY`
  - `ARGV-PARITY`
  - `MAIN-CLOSED`
  - `MAIN-STATIC`
  - `WINDOW-ADMIT`
  - `BOOTSTRAP-0020`
  - `S2-HANDSHAKE`
  - `S2-PUBLISH`
  - `F30-compose`

## r66-static

- Behaviour: Static kit check: state STATIC_CHECK_OK, authority_unestablished lists the 7 kinds in order (semantics, current_facts, admission, interpreter, socket, client, capsule_trust), operational HELD, host_calls 0, native_admission null.
- New command: `python3 -I -S -B M-native-recovery-a53d8130-r66/native-launch.py check`
- Old command: `/usr/bin/python3 -I -S -B B/.../native-launch.py check`
- Old evidence: `B/r66-root-repair-checks/static/stdout`
- Paths: `M-native-recovery-a53d8130-r66/native-launch.py`, `M-native-recovery-a53d8130-r66/recovery.py`, `M-native-recovery-a53d8130-r66/manifest.json`
- IDs (1):

  - `STATIC_CHECK_OK`

## r66-tsc

- Behaviour: Strict type check of the three kit TS files exits 0 with no diagnostics.
- New command: `bun --no-env-file --config=/dev/null node_modules/typescript/bin/tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler --allowImportingTsExtensions --typeRoots node_modules/@types --types bun M-native-recovery-a53d8130-r66/native-api.ts M-native-recovery-a53d8130-r66/check-adapter.ts M-native-recovery-a53d8130-r66/sealed-authority.generated.ts`
- Old command: `mutation-r66/run-check.sh NAME tsc`
- Old evidence: `B/r66-binding-evidence/attempt-11-tsc`
- Paths: `M-native-recovery-a53d8130-r66/native-api.ts`, `M-native-recovery-a53d8130-r66/check-adapter.ts`, `M-native-recovery-a53d8130-r66/sealed-authority.generated.ts`
- IDs (1):

  - `tsc-strict-noEmit`

## rebind-controls

- Behaviour: Positive/negative controls of the R66 rebind builder (stale, alias, mutation, trust/self-reference, size, authority promotion, F6 canary): every case ok, failed=[], exit 0.
- New command: `python3 -I -S -B R-bindings-r66/check_rebind.py`
- Old command: `/usr/bin/python3 -I -S -B B/R-bindings-r66/check_rebind.py`
- Old evidence: `B/r66-root-repair-checks/builder-controls/stdout`
- Paths: `R-bindings-r66/check_rebind.py`, `R-bindings-r66/rebind_builder.py`
- IDs (49):

  - `P0-default-plan`
  - `P1-fake-R-complete`
  - `P2-distinct-fake-R`
  - `P3-rebind-members`
  - `P4-M-phase-reference`
  - `P5-incomplete-no-vectors`
  - `P6-F2-missing-M-pin-withholds`
  - `P7-F2-missing-R-pin-withholds`
  - `P8-F2-missing-both-pins-withholds`
  - `P9-F2-both-pins-matched-emits`
  - `P10-F2-M-phase-pins`
  - `N-wrong-M-base`
  - `N-R-equals-D`
  - `N-old-map`
  - `N-old-wrapper`
  - `N-old-source-dir`
  - `N-malformed-commit`
  - `N-missing-identity-key`
  - `N-capsule-sha-supplied`
  - `N-malformed-pin`
  - `N-malformed-boot`
  - `N-stale-binding`
  - `N-stale-kit-M`
  - `N-stale-kit-R`
  - `N-self-ref-original`
  - `N-self-ref-kit-root`
  - `N-self-ref-out-dir`
  - `N-mi-self-ref`
  - `N-recovery-not-bool`
  - `N-window-reversed`
  - `N-F2-M-pin-swapped-to-R`
  - `N-F2-R-pin-swapped-to-M`
  - `N-F2-R-pin-malformed`
  - `N-alias-python`
  - `N-alias-binding`
  - `N-promote-status`
  - `N-promote-value`
  - `N-promote-sealed-key`
  - `N-extra-record-key`
  - `N-fixture-tag`
  - `N-oversize-record`
  - `N-extra-argv`
  - `N-oversize-literal`
  - `N-unallowlisted-occurrence`
  - `N-nonbinding-change-detected`
  - `N-authority-not-held`
  - `N-F6-repinned-kit-not-executed`
  - `P11-F6-default-plan-accepted-kit`
  - `S-frozen-untouched`

## rebind-default-plan

- Behaviour: Effect-free default plan: status DRAFT_HELD_UNADMITTED, 7 gates UNESTABLISHED, operational HELD, no binding/vectors/admission, source.identity missing.
- New command: `python3 -I -S -B R-bindings-r66/rebind_builder.py plan`
- Old command: `/usr/bin/python3 -I -S -B B/R-bindings-r66/rebind_builder.py plan`
- Old evidence: `B/r66-root-repair-checks/builder-plan/stdout`
- Paths: `R-bindings-r66/rebind_builder.py`
- IDs (1):

  - `DRAFT_HELD_UNADMITTED`

## r66-mutation

- Behaviour: Each exec-prologue.py mutant in a private kit copy makes check-fakes fail every expected case with nonzero exit and empty stderr; baseline passes; all_caught true.
- New command: `python3 -I -S -B mutation-r66/mutation-controls.py <new mutant root> M-native-recovery-a53d8130-r66 .`
- Old command: `mutation-r66/run-check.sh NAME mutation (scratch B/K/E paths)`
- Old evidence: `B/r66-binding-evidence/attempt-13-mutation/stdout`
- Paths: `mutation-r66/mutation-controls.py`
- IDs (9):

  - `baseline`
  - `extra-key-forward` (expected failing: F10-TEL, F10-XTRA, F7)
  - `mutate-supplied` (expected failing: F10)
  - `no-argv-guard` (expected failing: F10, F10-CAP)
  - `no-env-guard` (expected failing: F10)
  - `no-pass-fds` (expected failing: F10, F10-TEL)
  - `no-telemetry` (expected failing: F10, F10-TEL)
  - `shell-true` (expected failing: F10, F10-TEL)
  - `telemetry-value` (expected failing: F10, F10-TEL, F7)

## b2-mutation

- Behaviour: In-memory recovery/bridge/host/authority mutants each fail at least one named S1/B2 case; unmutated cases PASS; hand-edited sealed TS (re-pinned) refused by recovery.static_check; ok true.
- New command: `python3 -I -S -B mutation-r64/b2-mutation-controls.py M-native-recovery-a53d8130-r66`
- Old command: `mutation-r64/run-check.sh NAME mutation`
- Old evidence: `B/r64-b2-repair-evidence/attempt-27-mutation/stdout (against the R64 kit; anchors verified present once in R66)`
- Paths: `mutation-r64/b2-mutation-controls.py`
- IDs (26):

  - `baseline:S1-OWNER`
  - `baseline:B2-FORWARD`
  - `baseline:B2-CLI`
  - `baseline:B2-BRIDGE`
  - `baseline:B2-RECOVERY`
  - `mutant:recovery-no-operator-admission` (expected failing: B2-CLI)
  - `mutant:recovery-static-before-admission` (expected failing: B2-CLI)
  - `mutant:recovery-gate-launch-only` (expected failing: B2-RECOVERY)
  - `mutant:recovery-host-purpose-launch` (expected failing: B2-RECOVERY)
  - `mutant:bridge-no-admit-launch` (expected failing: B2-BRIDGE, S1-OWNER)
  - `mutant:bridge-admit-after-binding-read` (expected failing: B2-BRIDGE, S1-OWNER)
  - `mutant:host-default-purpose` (expected failing: B2-RECOVERY)
  - `mutant:authority-no-digest-check` (expected failing: B2-FORWARD)
  - `mutant:authority-recovery-all-verbs` (expected failing: B2-RECOVERY)
  - `mutant:authority-recovery-before-start` (expected failing: B2-RECOVERY)
  - `mutant:authority-recovery-not-bool` (expected failing: B2-RECOVERY)
  - `mutant:authority-binding-alias` (expected failing: B2-FORWARD)
  - `mutant:authority-r63-flags` (expected failing: B2-FORWARD)
  - `mutant:authority-no-argv-sha` (expected failing: B2-FORWARD)
  - `mutant:authority-admit-launch-status-vector` (expected failing: B2-FORWARD, B2-BRIDGE)
  - `static:baseline`
  - `static:flipped-status`
  - `static:operator-flag-hand-edit`
  - `static:outer-flags-hand-edit`
  - `static:recovery-verbs-hand-edit`
  - `static:trailing-byte`

## ts-mutation

- Behaviour: Each native-api.ts mutant makes check-adapter exit nonzero with every expected case not ok.
- New command: `python3 -I -S -B mutation-r64/b2-ts-mutant.py M-native-recovery-a53d8130-r66 <tsmut-NAME sibling kit> <NAME> && bun --no-env-file --config=/dev/null <tsmut-NAME>/check-adapter.ts <evidence-dir> <fakes stdout>`
- Old command: `mutation-r64/run-tsmut.sh NAME MUTANT FAKES_ATTEMPT`
- Old evidence: `B/r64-b2-repair-evidence/attempt-16..27 (run-tsmut.sh)`
- Paths: `mutation-r64/b2-ts-mutant.py`
- IDs (7):

  - `main-no-admit-launch` (expected failing: MAIN-STATIC, WINDOW-ADMIT)
  - `main-gate-purpose-status` (expected failing: MAIN-STATIC, WINDOW-ADMIT)
  - `gate-recovery-all-verbs` (expected failing: SEALED-PARITY, WINDOW-ADMIT)
  - `gate-no-digest-check` (expected failing: SEALED-PARITY)
  - `argv-binding-alias` (expected failing: ARGV-PARITY)
  - `digest-no-ascii-escape` (expected failing: ARGV-PARITY)
  - `admit-launch-status-vector` (expected failing: WINDOW-ADMIT)

## regeneration

- Behaviour: Regenerating the assembled prologue, sealed TS, manifest/SHA256SUMS from committed inputs reproduces the committed kit bytes exactly; verify-prologue reports every input unchanged.
- New command: `python3 -I -S -B mutation-r66/gen-prologue.py|mutation-r64/b2-gen-sealed-ts.py|mutation-r66/repin.py|mutation-r64/b2-verify-prologue.py <regen kit copy> <pristine kit> <report>`
- Old command: `run-check.sh NAME gen-prologue|repin (scratch custody)`
- Old evidence: `B/r66-binding-evidence/attempt-01-gen-prologue, attempt-05/14-repin; r64-b2-repair-evidence gen-sealed-ts/verify-prologue attempts`
- Paths: `mutation-r66/gen-prologue.py`, `mutation-r66/repin.py`, `mutation-r64/b2-gen-sealed-ts.py`, `mutation-r64/b2-verify-prologue.py`
- IDs (4):

  - `gen-prologue-identical`
  - `sealed-ts-identical`
  - `repin-identical`
  - `verify-prologue`

## v2-check-native

- Behaviour: unittest verbosity 2: every named test ok, "Ran 13 tests", OK, exit 0.
- New command: `python3 -I -S -B M-native-a53d8130-v2/check-native.py`
- Old command: `python3 -I -S -B B/M-native-a53d8130-v2/check-native.py`
- Old evidence: `B/r35-root-native-repair2-checks/check-native.py.stderr`
- Paths: `M-native-a53d8130-v2/check-native.py`
- IDs (13):

  - `test_N34_1_no_TTL_or_collector_minimum_and_real_window_rechecked`
  - `test_N34_2_actual_finite_binding_and_map_validator_then_changed_input_refuse`
  - `test_N34_3_root_tool_positive_unsafe_owner_write_and_root_authority_negative`
  - `test_N34_4_FIFO_refused_before_open_and_regular_open_nonblocking`
  - `test_N35_SOURCE_managed_2775_and_directory_boundaries`
  - `test_ast_only_stdlib_no_environment_inventory_and_one_real_process_call`
  - `test_authority_changed_during_verification`
  - `test_exact_argv_single_call_status_and_both_output_refusals`
  - `test_external_prerequisites_refuse_each_unknown_but_no_future_cli_results`
  - `test_missing_changed_tool_and_wrong_command_route_refuse_before_launch`
  - `test_pin_reader_links_duplicates_and_unsafe_write_refuse`
  - `test_unpinned_false_malformed_changed_authority_never_verify`
  - `test_v5_exact_bindings_and_old_v4_refusal`

## v2-check-capture

- Behaviour: unittest verbosity 2: every named test ok, "Ran 8 tests", OK, exit 0.
- New command: `python3 -I -S -B M-native-a53d8130-v2/check-capture.py`
- Old command: `python3 -I -S -B B/M-native-a53d8130-v2/check-capture.py`
- Old evidence: `B/r35-root-native-repair2-checks/check-capture.py.stderr`
- Paths: `M-native-a53d8130-v2/check-capture.py`
- IDs (8):

  - `test_N35_IMPORT_alternate_valid_cache_cannot_replace_guard_source`
  - `test_N35_SOURCE_managed_2775_and_directory_boundaries`
  - `test_ast_no_product_process_network_or_environment_inventory`
  - `test_exact_public_data_stdout_and_no_acceptance_or_writes`
  - `test_fifo_nonblocking_stable_reader_and_changed_source_refusal`
  - `test_missing_tool_unsafe_write_and_directory_refuse_without_partial_stdout`
  - `test_physical_tool_target_but_map_symlink_and_source_alias_refuse`
  - `test_root_tool_positive_foreign_owner_and_root_map_negative`

## r59-check-collector

- Behaviour: Collector connected fakes: kind R59_CONNECTED_FAKE_ONLY, every case pass_expected, failures=[], ast_failures=[], every ast check true except ast:changed_functions, which lists the changed functions (check, establish_private_group, main, parent_safe, parse_private_group), 0 capture/host calls.
- New command: `python3 -I -S -B M-qualification-a53d8130-r59/check-collector.py`
- Old command: `python3 -I -S -B B/M-qualification-a53d8130-r59/check-collector.py`
- Old evidence: `B/r59-root-review-fix-checks/0-stdout.txt`
- Paths: `M-qualification-a53d8130-r59/check-collector.py`, `M-qualification-a53d8130-r59/collector.py`, `M-recovery-facts-a53d8130-v3/capture-facts.py`
- IDs (222):

  - `refused-argv-old-attest-valid-shape`
  - `refused-argv-old-attest-bare`
  - `refused-argv-old-attest-empty`
  - `refused-argv-old-attest-reversed`
  - `refused-argv-old-attest-split`
  - `refused-argv-old-attest-alone`
  - `refused-argv-old-attest-check`
  - `refused-argv-capture-extra`
  - `refused-argv-capture-duplicate`
  - `refused-argv-check-then-capture`
  - `refused-argv-capture-then-check`
  - `refused-argv-capture-equals`
  - `refused-argv-capture-uppercase`
  - `refused-argv-capture-space`
  - `refused-argv-capture-newline`
  - `refused-argv-capture-nul`
  - `refused-argv-capture-bare-word`
  - `refused-argv-empty-string`
  - `refused-argv-check-extra`
  - `refused-argv-tuple-not-list`
  - `plain-capture-private-group-no-owner-certificate`
  - `plain-capture-no-groupwrite-no-ctypes`
  - `ctypes-abi-32bit-refused`
  - `ctypes-import-refused`
  - `public-group-locked-x`
  - `public-group-locked-!`
  - `public-group-locked-*`
  - `public-group-password-refuses-empty`
  - `public-group-password-refuses-hash`
  - `public-group-password-refuses-unknown`
  - `public-group-password-refuses-double-lock`
  - `public-group-password-refuses-lock-prefix`
  - `public-group-password-refuses-uppercase`
  - `private-caller-group-2775-pass`
  - `private-caller-group-0775-pass`
  - `setgid-only-pass`
  - `0755-pass`
  - `gid-not-uid-pass`
  - `explicit-self-only-pass`
  - `explicit-initgroups-files-pass`
  - `all-input-private-group-pass-/tools`
  - `otherwrite/tools`
  - `group-other/tools`
  - `root-groupwrite/tools`
  - `wrong-owner/tools`
  - `wrong-gid/tools`
  - `all-input-private-group-pass-/sealed`
  - `otherwrite/sealed`
  - `group-other/sealed`
  - `root-groupwrite/sealed`
  - `wrong-owner/sealed`
  - `wrong-gid/sealed`
  - `all-input-private-group-pass-/proc`
  - `otherwrite/proc`
  - `group-other/proc`
  - `root-groupwrite/proc`
  - `wrong-owner/proc`
  - `wrong-gid/proc`
  - `worldwrite-root-refused`
  - `bootstrap-cannot-use-private-group`
  - `bootstrap-root-0020-/`
  - `bootstrap-root-0020-/etc`
  - `bootstrap-leaf-owner`
  - `bootstrap-leaf-mode`
  - `bootstrap-leaf-nonpublic`
  - `bootstrap-leaf-links`
  - `bootstrap-leaf-oversize`
  - `proof-other-primary`
  - `proof-explicit-other`
  - `proof-unknown-member`
  - `proof-duplicate-gid`
  - `proof-duplicate-uid`
  - `proof-duplicate-user-name`
  - `proof-duplicate-group-name`
  - `proof-duplicate-member`
  - `proof-wrong-group-name`
  - `proof-malformed-account`
  - `proof-malformed-group`
  - `proof-nonascii-account`
  - `proof-empty-nss`
  - `proof-nss-systemd`
  - `proof-nss-ldap`
  - `proof-nss-compat`
  - `proof-nss-partial`
  - `proof-nss-action`
  - `proof-nss-duplicate`
  - `proof-initgroups-remote`
  - `proof-wrong-effective-uid`
  - `proof-wrong-effective-gid`
  - `proof-wrong-saved-uid`
  - `proof-wrong-saved-gid`
  - `proof-wrong-primary-gid`
  - `proof-root-caller`
  - `proof-unsupported-platform`
  - `ACL-present-grant`
  - `ACL-empty-value`
  - `ACL-unsupported`
  - `ACL-io-error`
  - `ACL-unknown`
  - `filesystem-overlay`
  - `filesystem-unknown`
  - `filesystem-error`
  - `stale-database-bytes`
  - `stale-database-gid`
  - `stale-database-inode`
  - `stale-caller-gid`
  - `stale-caller-uid`
  - `parent-read-race-st_gid`
  - `parent-read-race-st_mode`
  - `parent-read-race-st_uid`
  - `parent-read-race-st_ino`
  - `parent-read-race-st_nlink`
  - `parent-read-race-st_size`
  - `parent-read-race-st_mtime_ns`
  - `parent-read-race-st_ctime_ns`
  - `parent-named-entry-race`
  - `strict-leaf-under-private-parent`
  - `no-proof-fallback`
  - `ACL-changes-after-open`
  - `ancestor-open-gid-race`
  - `bootstrap-READ-preserved-through-all-cleanup`
  - `known-filesystem-1481003842`
  - `known-filesystem-16914836`
  - `complete-emission-explicit-flush-Source2775`
  - `default-static-only`
  - `check-static-only`
  - `reject---diagnose`
  - `reject---fake`
  - `manifest-shape`
  - `manifest-old-policy`
  - `manifest-flat-v3-shape`
  - `manifest-extra-member`
  - `manifest-missing-member`
  - `static-member-hash`
  - `refused-argv-old-flag-before-static`
  - `static-hash`
  - `static-AST`
  - `closed-pin-capture_code`
  - `closed-pin-guard_code`
  - `closed-pin-source_map`
  - `missing-before-declarations`
  - `nonphysical-before-declarations`
  - `unknown-declarations-runtime`
  - `unknown-declarations-oserror`
  - `account-not-required-host`
  - `hostname`
  - `unknown-host-runtime`
  - `missing-boot`
  - `boot-text`
  - `boot-uuid`
  - `boot-bound`
  - `python-missing`
  - `python-relative`
  - `ssh-lookup`
  - `python-owner`
  - `python-mode`
  - `python-setuid`
  - `python-zero-links`
  - `python-symlink`
  - `python-fifo`
  - `python-executable`
  - `python-bound`
  - `python-length`
  - `tool-parent-mode2777`
  - `tool-parent-owner`
  - `tool-parent-type`
  - `open-identity`
  - `read-identity`
  - `read-first`
  - `READ-plus-file-and-dir-close`
  - `READ-plus-file-close`
  - `READ-plus-dir-close`
  - `unknown-READ-plus-cleanup-failures`
  - `PARENT_MODE-plus-dir-close`
  - `OWNER-plus-dir-close`
  - `file-close-first`
  - `file-and-dir-close-first`
  - `dir-close-first`
  - `acquired-child-owned-before-stat-failure`
  - `acquired-child-plus-cleanup-failures`
  - `uncertain-close-never-retried`
  - `installed-tool-hardlinks`
  - `Source-owner`
  - `Source-world-write`
  - `Source-nonphysical`
  - `Source-race`
  - `Source-lstat-missing-uncertain`
  - `Source-runtime-uncertain`
  - `old-bun-missing`
  - `old-tool-mode`
  - `map-owner`
  - `map-single-link`
  - `map-consumption-repin`
  - `kind-crosscheck`
  - `ssh-crosscheck`
  - `map-crosscheck`
  - `boot-recheck`
  - `host-recheck`
  - `output-bound`
  - `serialization-distinct`
  - `stdout-prewrite`
  - `stdout-partial`
  - `stdout-short`
  - `stdout-flush`
  - `refusal-stderr-prewrite`
  - `refusal-stderr-partial`
  - `refusal-stderr-short`
  - `refusal-stderr-flush`
  - `terminal-no-shutdown-retry-success`
  - `terminal-no-shutdown-retry-short`
  - `terminal-no-shutdown-retry-prewrite`
  - `terminal-no-shutdown-retry-flush`
  - `ast:changed_functions`
  - `ast:changed_functions_expected`
  - `ast:members_match`
  - `ast:no_attest_strings`
  - `ast:no_domain_attested`
  - `ast:no_exec_besides_sealed_loader`
  - `ast:policy_constant`
  - `ast:same_function_names`
  - `ast:sealed_pins_unchanged`
  - `ast:unchanged_functions_identical`

## r59-records

- Behaviour: Records self-check: kind R59_RECORDS_SELF_CHECK_FAKE_ONLY, every case ok, failures=[].
- New command: `python3 -I -S -B M-qualification-a53d8130-r59/qualification-records.py --self-check`
- Old command: `python3 -I -S -B B/.../qualification-records.py --self-check`
- Old evidence: `B/r59-root-review-fix-checks/1-stdout.txt`
- Paths: `M-qualification-a53d8130-r59/qualification-records.py`
- IDs (56):

  - `positive-fake-consistent-unadmitted`
  - `missing-collector`
  - `collector-extra-field`
  - `collector-admission-claim`
  - `foreign-commit`
  - `old-policy`
  - `missing-class`
  - `five-class-inventory-as-plan`
  - `plan-exclusions-field`
  - `top-level-exclusions-field`
  - `superseded-lane-plan-first-revision`
  - `superseded-lane-plan-pre-review-repair`
  - `lane-plan-hash-uppercase`
  - `excluded-class-row-pre`
  - `heavy-base-builder-dropped`
  - `socket-dev-zero-lower-bound`
  - `socket-dev-u64-max`
  - `socket-dev-negative`
  - `socket-dev-u64-overflow`
  - `socket-ino-zero`
  - `socket-ino-one-lower-bound`
  - `socket-ino-u64-max`
  - `socket-ino-negative`
  - `socket-ino-u64-overflow`
  - `socket-ino-bool`
  - `socket-dev-float`
  - `opaque-tools-content-consistency-only`
  - `opaque-old-capture-content-consistency-only`
  - `missing-service`
  - `tcp-topology`
  - `foreign-host`
  - `foreign-boot`
  - `client-mismatch`
  - `socket-mismatch`
  - `tcp-endpoint`
  - `plan-mismatch`
  - `pre-post-unstable`
  - `missing-selection-row`
  - `duplicate-selection-row`
  - `unknown-class`
  - `missing-selection`
  - `missing-authority`
  - `authority-not-user`
  - `authority-not-mi`
  - `extra-top-level`
  - `not-a-dict`
  - `source-plan-list`
  - `source-plan-string`
  - `records-list`
  - `collector-tools-not-object`
  - `collector-uid-float`
  - `socket-dev-bool`
  - `row-not-object`
  - `row-class-list`
  - `row-endpoint-nested`
  - `row-plan-missing`

## r59-collector-static

- Behaviour: Static-only collector check: kind STATIC_CHECK_ONLY, accepted null, native_admission null, exit 0.
- New command: `python3 -I -S -B M-qualification-a53d8130-r59/collector.py --check`
- Old command: `collector.py --check`
- Old evidence: `B/r59-release-records/mi-static-commands.json`
- Paths: `M-qualification-a53d8130-r59/collector.py`
- IDs (1):

  - `STATIC_CHECK_ONLY`

## r60-check-diagnostic

- Behaviour: Context diagnostic connected controls: every named case PASS, SUMMARY failed=0, exit 0.
- New command: `python3 -I -S -B M-context-diagnostic-a53d8130-r60/check-diagnostic.py`
- Old command: `python3 -I -S -B B/.../check-diagnostic.py`
- Old evidence: `B/r60-m1-writer/check-run.txt (tail also in r60-root-m1-checks/receipt.json)`
- Paths: `M-context-diagnostic-a53d8130-r60/check-diagnostic.py`, `M-context-diagnostic-a53d8130-r60/diagnostic.py`
- IDs (285):

  - `cli refuses ['--capture'] before any read/import`
  - `cli refuses ['--run'] before any read/import`
  - `cli refuses ['--execute'] before any read/import`
  - `cli refuses ['--qualify'] before any read/import`
  - `cli refuses ['--sample'] before any read/import`
  - `cli refuses ['--live'] before any read/import`
  - `cli refuses ['--binding', '/x'] before any read/import`
  - `cli refuses ['--client', '/opt/sentinelclient/bin/docker'] before any read/import`
  - `cli refuses ['--socket', '/run/sentinelsock/docker.sock'] before any read/import`
  - `cli refuses ['--check', '--capture'] before any read/import`
  - `cli refuses ['--capture', '--check'] before any read/import`
  - `cli refuses ['--check', '--check'] before any read/import`
  - `cli refuses ['check'] before any read/import`
  - `cli refuses ['-c'] before any read/import`
  - `cli refuses ['--CHECK'] before any read/import`
  - `cli refuses ['--check '] before any read/import`
  - `cli refuses ['--check=1'] before any read/import`
  - `cli refuses ['--dry-run'] before any read/import`
  - `cli refuses ['--self-check'] before any read/import`
  - `cli refuses ['--attest-admin-domain-v1'] before any read/import`
  - `cli refuses ['--help'] before any read/import`
  - `cli refuses ['-h'] before any read/import`
  - `cli refuses ['--version'] before any read/import`
  - `cli refuses ['--'] before any read/import`
  - `cli refuses [''] before any read/import`
  - `cli refuses ['--release'] before any read/import`
  - `cli refuses ['--admit'] before any read/import`
  - `cli refuses ['--context', 'default'] before any read/import`
  - `cli refuses ['-H', 'unix:///x'] before any read/import`
  - `cli refuses ['--format', 'json'] before any read/import`
  - `cli refuses ['--env', 'A=B'] before any read/import`
  - `cli refuses ['--interval'] before any read/import`
  - `cli refuses ['--pre'] before any read/import`
  - `cli refuses ['--post'] before any read/import`
  - `cli refuses ['--user', 'User'] before any read/import`
  - `cli refuses ['--mi', 'MI'] before any read/import`
  - `cli refuses ['--authority', 'true'] before any read/import`
  - `cli refuses non-list/non-str argv '--check'`
  - `cli refuses non-list/non-str argv ('--check',)`
  - `cli refuses non-list/non-str argv None`
  - `cli refuses non-list/non-str argv [b'--check']`
  - `cli refuses non-list/non-str argv [1]`
  - `cli [] static check passes on fake packet`
  - `cli ['--check'] static check passes on fake packet`
  - `static check fails on tampered member`
  - `static check fails closed on unreadable manifest`
  - `no communicate/check_output/run/system/kill/terminate attribute`
  - `no capture_output keyword`
  - `single Popen: stdin DEVNULL, shell False, new session, close_fds`
  - `top-level imports are pure only`
  - `closed-entry AST check accepts the module`
  - `closed-entry AST check rejects a reachable sampler`
  - `S1 closed-entry AST rejects reviewer: __main__ block reaching RealSys/qualify_attempt`
  - `S1 closed-entry AST rejects reviewer: module-level assignment RealSys()`
  - `S1 closed-entry AST rejects reviewer: CLI helper _nulls constructing RealSys`
  - `S1 closed-entry AST rejects module-level call of a helper that constructs RealSys`
  - `S1 closed-entry AST rejects class-body statement constructing RealSys`
  - `S1 closed-entry AST rejects default argument naming run_bounded`
  - `S1 closed-entry AST rejects decorator naming qualify_attempt`
  - `S1 closed-entry AST rejects two-level CLI helper chain reaching validate_binding`
  - `S1 closed-entry AST rejects __main__ block dynamic getattr`
  - `S1 closed-entry AST rejects __main__ block importing os`
  - `S1 closed-entry AST rejects CLI helper using a dunder attribute`
  - `S1 closed-entry AST accepts harmless module-level constant`
  - `S1 closed-entry AST accepts unreached helper naming RealSys (not load-time, not CLI-reached)`
  - `S1 closed-entry AST accepts pure CLI-reached helper`
  - `module load touched no host module`
  - `independent digest equals module digest`
  - `valid binding with test trust and private anchor validates`
  - `sealed (empty) trust: authority UNESTABLISHED`
  - `sealed (empty) trust with an anchor: authority UNESTABLISHED`
  - `binding refuses non-dict`
  - `binding refuses extra key`
  - `binding refuses missing authority`
  - `binding refuses schema`
  - `binding refuses commit`
  - `binding refuses tree`
  - `binding refuses old plan`
  - `binding refuses relative client`
  - `binding refuses dotdot client`
  - `binding refuses client sha`
  - `binding refuses client version bool`
  - `binding refuses client extra`
  - `binding refuses socket long`
  - `binding refuses socket tcp`
  - `binding refuses three classes`
  - `binding refuses ci_base_builder added`
  - `binding refuses class order`
  - `binding refuses GH_TOKEN env`
  - `binding refuses DOCKER_HOST env`
  - `binding refuses DOCKER_CONTEXT env`
  - `binding refuses missing TMPDIR`
  - `binding refuses NUL env`
  - `binding refuses relative cwd`
  - `binding refuses authority User string`
  - `binding refuses authority MI string`
  - `binding refuses authority bool`
  - `binding refuses authority extra`
  - `trusted refs bound to another binding refuse`
  - `unknown MI reference refuses`
  - `malformed trust refuses`
  - `ValidatedBinding cannot be forged outside the validator`
  - `unvalidated binding: no spawn`
  - `binding checks touched no host module`
  - `F1 baseline validates under the once-formed anchor`
  - `F1 native_base HOME mutation: same public digest, refused by private anchor`
  - `F1 native_base PATH mutation: same public digest, refused by private anchor`
  - `F1 native_base TMPDIR mutation: same public digest, refused by private anchor`
  - `F1 native_base cwd mutation with matching public trust: refused by private anchor`
  - `F1 ci_direct HOME mutation: same public digest, refused by private anchor`
  - `F1 ci_direct PATH mutation: same public digest, refused by private anchor`
  - `F1 ci_direct TMPDIR mutation: same public digest, refused by private anchor`
  - `F1 ci_direct cwd mutation with matching public trust: refused by private anchor`
  - `F1 heavy_direct HOME mutation: same public digest, refused by private anchor`
  - `F1 heavy_direct PATH mutation: same public digest, refused by private anchor`
  - `F1 heavy_direct TMPDIR mutation: same public digest, refused by private anchor`
  - `F1 heavy_direct cwd mutation with matching public trust: refused by private anchor`
  - `F1 heavy_base_builder HOME mutation: same public digest, refused by private anchor`
  - `F1 heavy_base_builder PATH mutation: same public digest, refused by private anchor`
  - `F1 heavy_base_builder TMPDIR mutation: same public digest, refused by private anchor`
  - `F1 heavy_base_builder cwd mutation with matching public trust: refused by private anchor`
  - `F1 baseline still validates after the mutation probes`
  - `F1 no anchor (sealed none): SOURCE_TUPLE_UNESTABLISHED`
  - `F1 anchor stand-in plain profile dict refused as malformed`
  - `F1 anchor stand-in True refused as malformed`
  - `F1 anchor stand-in digest string refused as malformed`
  - `F1 anchor copies its profile: later profile edits do not change it`
  - `F1 anchor construction refuses missing class`
  - `F1 anchor construction refuses extra env name`
  - `F1 anchor construction refuses str subclass value`
  - `F1 anchor construction refuses relative cwd`
  - `F1 str-subclass binding value refused before comparison`
  - `F1 spawns use the copied compared values, not later binding edits`
  - `F1 anchor repr redacted; pickle, copy and deepcopy refused`
  - `F1 refusal codes carry no private value`
  - `F1 checks touched no host module`
  - `D1 temporal-scope constant bound in the public authority view`
  - `D1 trust formed over a view without the temporal scope refuses`
  - `D1 public view holds env names only, no env values`
  - `D1 checks touched no host module`
  - `success: exactly 16 calls, exact argv/cwd/env in class order`
  - `D1 success: post pass follows pre directly, one fixed 16-call sequence`
  - `success: DATA_ONLY_NOT_ADMISSION with null admission fields`
  - `D1 outward label: qualification pass only, MI confirmation and whole-run stability null`
  - `success: rows are fixed classes only`
  - `success: no private value in output`
  - `success: no kill sent`
  - `success: every pipe closed`
  - `success: no host module touched`
  - `budget allows 16 and refuses the 17th`
  - `exhausted budget refuses before spawn`
  - `no third argv vector exists`
  - `stdout 4096 bytes accepted`
  - `stdout 4097 bytes: STDOUT_CAP`
  - `stderr 4096 bytes: first-byte STDERR_NONEMPTY before exit, bounded read`
  - `stderr 4097 bytes: first-byte STDERR_NONEMPTY (not a later STDERR_CAP), bounded read`
  - `one stderr byte stops at once (0.125 s), not at exit`
  - `read returning more bytes than requested: BACKEND_ERROR, owned group killed`
  - `chunked stdout over time crossing cap stops at first excess chunk`
  - `100000-byte burst never buffered past cap+1`
  - `chunked exactly 4096 bytes accepted`
  - `completion before 2 s accepted`
  - `exit exactly at 2 s: DEADLINE`
  - `output exactly at 2 s: DEADLINE`
  - `open pipe past deadline: DEADLINE, own group SIGKILLed, reaped`
  - `deadline is global across chunks (no reset per read)`
  - `slow trickle output stops at the 2 s global deadline`
  - `F2 spawn returning at 2.25 s: DEADLINE, no success, owned group killed, cleanup COMPLETE`
  - `F2 spawn returning at exactly 2 s: DEADLINE`
  - `F2 spawn 1.5 s + exit 0.5 s reaches 2 s total: DEADLINE`
  - `F2 spawn 1.0 s + exit 0.5 s: success, first select bounded by the remaining 1.0 s`
  - `F2 late spawn with failed kill keeps DEADLINE first, cleanup INCOMPLETE`
  - `F2 late spawn inside an attempt stops DEADLINE at that call, no further spawn`
  - `STOP nonzero exit at ci_direct pre V1`
  - `STOP signaled exit at ci_direct pre V1`
  - `STOP stderr nonempty at ci_direct pre V1`
  - `STOP V1 invalid UTF-8 at ci_direct pre V1`
  - `STOP V1 no newline at ci_direct pre V1`
  - `STOP V1 two lines at ci_direct pre V1`
  - `STOP V1 CRLF at ci_direct pre V1`
  - `STOP V1 bad syntax space at ci_direct pre V1`
  - `STOP V1 bad syntax leading dash at ci_direct pre V1`
  - `STOP V1 name 65 chars at ci_direct pre V1`
  - `STOP V1 empty at ci_direct pre V1`
  - `STOP V2 invalid UTF-8 at heavy_direct pre V2`
  - `STOP V2 invalid JSON at heavy_direct pre V2`
  - `STOP V2 trailing JSON garbage at heavy_direct pre V2`
  - `STOP V2 NaN at heavy_direct pre V2`
  - `STOP V2 JSON number at heavy_direct pre V2`
  - `STOP V2 JSON null at heavy_direct pre V2`
  - `STOP V2 tcp endpoint at heavy_direct pre V2`
  - `STOP V2 other unix socket at heavy_direct pre V2`
  - `STOP V2 socket prefix only at heavy_direct pre V2`
  - `STOP V2 no newline at heavy_direct pre V2`
  - `STOP CONTEXT_CHANGED post ci_direct V1`
  - `STOP ENDPOINT_CHANGED (same decoded value, different private bytes)`
  - `D1 supplied False callback rejected before any spawn`
  - `D1 supplied exception callback rejected before any spawn`
  - `D1 supplied truthy non-True callback rejected before any spawn`
  - `D1 supplied True callback (old success form) rejected before any spawn`
  - `D1 supplied explicit None rejected before any spawn`
  - `D1 supplied keyword interval rejected before any spawn`
  - `D1 no supplied callback was ever invoked`
  - `F3 stderr at 0.1 s then stdout overflow at 0.4 s: STDERR_NONEMPTY wins`
  - `F3 stderr at 1.875 s beats the later 2 s deadline`
  - `F3 reverse order: stdout overflow at 0.1 s beats stderr at 0.4 s`
  - `F3 first failure survives failed cleanup (kill denied): INCOMPLETE recorded, code kept`
  - `STOP SPAWN_FAILED, no retry, no kill`
  - `read exception: BACKEND_ERROR, owned group killed, no leak`
  - `selector exception: BACKEND_ERROR`
  - `kill PermissionError: first failure DEADLINE preserved, cleanup INCOMPLETE`
  - `kill ignored: bounded cleanup wait then INCOMPLETE, DEADLINE preserved`
  - `kill ESRCH tolerated, still bounded reap attempt`
  - `close failure after DEADLINE: first failure preserved, INCOMPLETE`
  - `close failure on a clean call: CLEANUP_INCOMPLETE stop`
  - `selector close failure: CLEANUP_INCOMPLETE stop`
  - `leader exited but unreaped while pipe held: own group SIGKILLed (pid still reserved)`
  - `after reap: no signal, open pipe reported INCOMPLETE`
  - `after reap with pipes at EOF: no signal, COMPLETE`
  - `cap stop with failed kill keeps STDOUT_CAP`
  - `F4 KeyboardInterrupt immediately after owned spawn: owned group killed, bounded wait, both pipes closed, rethrown`
  - `F4 interruption creating the selector: owned cleanup, rethrown`
  - `F4 interruption during pipe setup: selector closed too, rethrown`
  - `F4 SystemExit(7) in select: same object and exit code rethrown after owned cleanup`
  - `F4 interruption after stdout bytes were read: rethrown with no private bytes in target frames`
  - `F4 SystemExit in the exit wait (child unreaped): owned group killed, rethrown, no outcome`
  - `F4 boundary: interruption inside popen (no owned child returned) propagates with no signal or close`
  - `F4 boundary: interruption before spawn propagates, nothing spawned`
  - `F4 interruption in cleanup kill after DEADLINE: bounded wait and both closes still run, rethrown`
  - `F4 SystemExit in the cleanup wait: selector and both pipes still closed, rethrown`
  - `F4 interruption closing stdout on a reaped clean call: stderr still closed, no signal, rethrown`
  - `F4 SystemExit closing stderr after a clean exit: rethrown, never a success outcome`
  - `F4 interruption closing the selector: both pipes still closed, rethrown`
  - `F4 body interruption then a second one in cleanup kill: the first is rethrown, remaining steps run`
  - `F4 engine: interruption in call 3 is rethrown (no STOP/success), call 3 owned group cleaned, no 4th spawn`
  - `F4 checks touched no host module`
  - `F4 RealSys over fake host modules: clean call succeeds, no signal, both pipes closed`
  - `F4 RealSys: KeyboardInterrupt after Popen.wait reaped the leader: no group signal, pipes closed, rethrown`
  - `F4 RealSys: KeyboardInterrupt with the leader unreaped: owned group SIGKILLed, bounded reap, pipes closed, rethrown`
  - `F4 RealSys checks imported only the fake host modules`
  - `private bytes repr redacted and unpicklable`
  - `validated binding repr redacted and unpicklable`
  - `privacy checks touched no host module`
  - `S2 valid 16-call attempt succeeds once`
  - `S2 valid16calls then reuse of the same ValidatedBinding: BINDING_CONSUMED before any spawn`
  - `S2 a third use is still refused before any spawn`
  - `S2 first attempt fails NONZERO_EXIT at call 3`
  - `S2 firstfailure then reuse: BINDING_CONSUMED before any spawn`
  - `S2 first attempt SPAWN_FAILED at call 1 then reuse refused before any spawn`
  - `S2 interrupted first attempt (rethrown) then reuse refused before any spawn`
  - `S2 an external callback is refused without execution and is not an accepted attempt`
  - `S2 the binding is consumed by the first accepted attempt, not by the refused callback`
  - `S2 an external callback on a consumed binding is still refused without execution`
  - `S2 consumed binding refuses after the callback probes`
  - `S2 boundary (documented): a new validator object is a new per-object attempt, not durable once-only`
  - `S2 checks touched no host module`
  - `S3 engine interruption at popen#3: rethrown, frames qualify_attempt/_one_call/run_bounded hold no env/tuple/stdout value`
  - `S2 binding stays consumed after the engine interruption at popen#3`
  - `S3 engine interruption at selector#3: rethrown, frames qualify_attempt/_one_call/run_bounded hold no env/tuple/stdout value`
  - `S2 binding stays consumed after the engine interruption at selector#3`
  - `S3 engine interruption at set_nonblocking#6: rethrown, frames qualify_attempt/_one_call/run_bounded hold no env/tuple/stdout value`
  - `S2 binding stays consumed after the engine interruption at set_nonblocking#6`
  - `S3 engine interruption at select#5: rethrown, frames qualify_attempt/_one_call/run_bounded hold no env/tuple/stdout value`
  - `S2 binding stays consumed after the engine interruption at select#5`
  - `S3 engine interruption at read#8: rethrown, frames qualify_attempt/_one_call/run_bounded hold no env/tuple/stdout value`
  - `S2 binding stays consumed after the engine interruption at read#8`
  - `S3 engine interruption at wait#3: rethrown, frames qualify_attempt/_one_call/run_bounded hold no env/tuple/stdout value`
  - `S2 binding stays consumed after the engine interruption at wait#3`
  - `S3 engine interruption at close_stdout#3: rethrown, frames qualify_attempt/_one_call/run_bounded hold no env/tuple/stdout value`
  - `S2 binding stays consumed after the engine interruption at close_stdout#3`
  - `S3 engine interruption at selector_close#3: rethrown, frames qualify_attempt/_one_call/run_bounded hold no env/tuple/stdout value`
  - `S2 binding stays consumed after the engine interruption at selector_close#3`
  - `S3 engine interruption at killpg#1: rethrown, frames qualify_attempt/_one_call/run_bounded hold no env/tuple/stdout value`
  - `S2 binding stays consumed after the engine interruption at killpg#1`
  - `S3 engine SystemExit(9): code kept, frames hold no private value, owned group of call 3 cleaned`
  - `S3 run_bounded interruption at monotonic#1: same object, original traceback and context dropped, no private local`
  - `S3 run_bounded interruption at popen#1: same object, original traceback and context dropped, no private local`
  - `S3 run_bounded interruption at monotonic#2: same object, original traceback and context dropped, no private local`
  - `S3 run_bounded interruption at read#2: same object, original traceback and context dropped, no private local`
  - `S3 run_bounded interruption at wait#1: same object, original traceback and context dropped, no private local`
  - `S3 interruption inside popen still signals and closes nothing`
  - `S3 interruption in cleanup kill after DEADLINE: owned cleanup unchanged, no private local`
  - `S3 RealSys over fake modules: KeyboardInterrupt rethrown with only the run_bounded frame, no private local`
  - `S3 normal first failure kept: DEADLINE with cleanup INCOMPLETE`
  - `S3 checks touched no host module`

## r60-diagnostic-static

- Behaviour: Static diagnostic check: status STATIC_OK_CLOSED, execution CLOSED, exit 0.
- New command: `python3 -I -S -B M-context-diagnostic-a53d8130-r60/diagnostic.py --check`
- Old command: `diagnostic.py --check`
- Old evidence: `B/r60-static-receipts/01..04`
- Paths: `M-context-diagnostic-a53d8130-r60/diagnostic.py`
- IDs (1):

  - `STATIC_OK_CLOSED`

## v3-check-capture-facts

- Behaviour: Recovery-facts connected fakes: kind R56_CONNECTED_FAKE_ONLY, every case pass_expected, failures=[], 0 capture/host calls.
- New command: `python3 -I -S -B M-recovery-facts-a53d8130-v3/check-capture-facts.py`
- Old command: `python3 -I -S -B B/M-recovery-facts-a53d8130-v3/check-capture-facts.py`
- Old evidence: `B/r56-root-fix-checks/r56-cw-fix/connected-results.json`
- Paths: `M-recovery-facts-a53d8130-v3/check-capture-facts.py`, `M-recovery-facts-a53d8130-v3/capture-facts.py`
- IDs (195):

  - `invalid-attestation-missing`
  - `invalid-attestation-bare`
  - `invalid-attestation-empty`
  - `invalid-attestation-short`
  - `invalid-attestation-long`
  - `invalid-attestation-uppercase`
  - `invalid-attestation-nonhex`
  - `invalid-attestation-newline`
  - `invalid-attestation-extra`
  - `invalid-attestation-duplicate`
  - `invalid-attestation-reversed`
  - `invalid-attestation-split`
  - `valid-fake-digest-not-owner-proof`
  - `public-group-locked-x`
  - `public-group-locked-!`
  - `public-group-locked-*`
  - `public-group-password-refuses-empty`
  - `public-group-password-refuses-hash`
  - `public-group-password-refuses-unknown`
  - `public-group-password-refuses-double-lock`
  - `public-group-password-refuses-lock-prefix`
  - `public-group-password-refuses-uppercase`
  - `private-caller-group-2775-pass`
  - `private-caller-group-0775-pass`
  - `setgid-only-pass`
  - `0755-pass`
  - `gid-not-uid-pass`
  - `explicit-self-only-pass`
  - `explicit-initgroups-files-pass`
  - `all-input-private-group-pass-/tools`
  - `otherwrite/tools`
  - `group-other/tools`
  - `root-groupwrite/tools`
  - `wrong-owner/tools`
  - `wrong-gid/tools`
  - `all-input-private-group-pass-/sealed`
  - `otherwrite/sealed`
  - `group-other/sealed`
  - `root-groupwrite/sealed`
  - `wrong-owner/sealed`
  - `wrong-gid/sealed`
  - `all-input-private-group-pass-/proc`
  - `otherwrite/proc`
  - `group-other/proc`
  - `root-groupwrite/proc`
  - `wrong-owner/proc`
  - `wrong-gid/proc`
  - `worldwrite-root-refused`
  - `bootstrap-cannot-use-private-group`
  - `bootstrap-root-0020-/`
  - `bootstrap-root-0020-/etc`
  - `bootstrap-leaf-owner`
  - `bootstrap-leaf-mode`
  - `bootstrap-leaf-nonpublic`
  - `bootstrap-leaf-links`
  - `bootstrap-leaf-oversize`
  - `proof-other-primary`
  - `proof-explicit-other`
  - `proof-unknown-member`
  - `proof-duplicate-gid`
  - `proof-duplicate-uid`
  - `proof-duplicate-user-name`
  - `proof-duplicate-group-name`
  - `proof-duplicate-member`
  - `proof-wrong-group-name`
  - `proof-malformed-account`
  - `proof-malformed-group`
  - `proof-nonascii-account`
  - `proof-empty-nss`
  - `proof-nss-systemd`
  - `proof-nss-ldap`
  - `proof-nss-compat`
  - `proof-nss-partial`
  - `proof-nss-action`
  - `proof-nss-duplicate`
  - `proof-initgroups-remote`
  - `proof-wrong-effective-uid`
  - `proof-wrong-effective-gid`
  - `proof-wrong-saved-uid`
  - `proof-wrong-saved-gid`
  - `proof-wrong-primary-gid`
  - `proof-root-caller`
  - `proof-unsupported-platform`
  - `ACL-present-grant`
  - `ACL-empty-value`
  - `ACL-unsupported`
  - `ACL-io-error`
  - `ACL-unknown`
  - `filesystem-overlay`
  - `filesystem-unknown`
  - `filesystem-error`
  - `stale-database-bytes`
  - `stale-database-gid`
  - `stale-database-inode`
  - `stale-caller-gid`
  - `stale-caller-uid`
  - `parent-read-race-st_gid`
  - `parent-read-race-st_mode`
  - `parent-read-race-st_uid`
  - `parent-read-race-st_ino`
  - `parent-read-race-st_nlink`
  - `parent-read-race-st_size`
  - `parent-read-race-st_mtime_ns`
  - `parent-read-race-st_ctime_ns`
  - `parent-named-entry-race`
  - `strict-leaf-under-private-parent`
  - `no-proof-fallback`
  - `ACL-changes-after-open`
  - `ancestor-open-gid-race`
  - `bootstrap-READ-preserved-through-all-cleanup`
  - `known-filesystem-1481003842`
  - `known-filesystem-16914836`
  - `complete-emission-explicit-flush-Source2775`
  - `default-static-only`
  - `check-static-only`
  - `reject---diagnose`
  - `reject---fake`
  - `manifest-shape`
  - `static-hash`
  - `static-AST`
  - `closed-pin-capture_code`
  - `closed-pin-guard_code`
  - `closed-pin-source_map`
  - `missing-before-declarations`
  - `nonphysical-before-declarations`
  - `unknown-declarations-runtime`
  - `unknown-declarations-oserror`
  - `account-not-required-host`
  - `hostname`
  - `unknown-host-runtime`
  - `missing-boot`
  - `boot-text`
  - `boot-uuid`
  - `boot-bound`
  - `python-missing`
  - `python-relative`
  - `ssh-lookup`
  - `python-owner`
  - `python-mode`
  - `python-setuid`
  - `python-zero-links`
  - `python-symlink`
  - `python-fifo`
  - `python-executable`
  - `python-bound`
  - `python-length`
  - `tool-parent-mode2777`
  - `tool-parent-owner`
  - `tool-parent-type`
  - `open-identity`
  - `read-identity`
  - `read-first`
  - `READ-plus-file-and-dir-close`
  - `READ-plus-file-close`
  - `READ-plus-dir-close`
  - `unknown-READ-plus-cleanup-failures`
  - `PARENT_MODE-plus-dir-close`
  - `OWNER-plus-dir-close`
  - `file-close-first`
  - `file-and-dir-close-first`
  - `dir-close-first`
  - `acquired-child-owned-before-stat-failure`
  - `acquired-child-plus-cleanup-failures`
  - `uncertain-close-never-retried`
  - `installed-tool-hardlinks`
  - `Source-owner`
  - `Source-world-write`
  - `Source-nonphysical`
  - `Source-race`
  - `Source-lstat-missing-uncertain`
  - `Source-runtime-uncertain`
  - `old-bun-missing`
  - `old-tool-mode`
  - `map-owner`
  - `map-single-link`
  - `map-consumption-repin`
  - `kind-crosscheck`
  - `ssh-crosscheck`
  - `map-crosscheck`
  - `boot-recheck`
  - `host-recheck`
  - `output-bound`
  - `serialization-distinct`
  - `stdout-prewrite`
  - `stdout-partial`
  - `stdout-short`
  - `stdout-flush`
  - `refusal-stderr-prewrite`
  - `refusal-stderr-partial`
  - `refusal-stderr-short`
  - `refusal-stderr-flush`
  - `terminal-no-shutdown-retry-success`
  - `terminal-no-shutdown-retry-short`
  - `terminal-no-shutdown-retry-prewrite`
  - `terminal-no-shutdown-retry-flush`

## v3-capture-facts-static

- Behaviour: Static-only capture-facts check: kind STATIC_CHECK_ONLY, exit 0.
- New command: `python3 -I -S -B M-recovery-facts-a53d8130-v3/capture-facts.py --check`
- Old command: `capture-facts.py --check`
- Old evidence: `B/M-recovery-facts-a53d8130-v3/MI-HANDOFF.md static command`
- Paths: `M-recovery-facts-a53d8130-v3/capture-facts.py`
- IDs (1):

  - `STATIC_CHECK_ONLY`

## test2-observer-fakes

- Behaviour: test2 observer fakes, run from the root-bound successor M-test2-current-a53d8130-v3-root-bound: stdout passed equals controls[] plus root_bound_controls[], receipt effect FAKE_ONLY_NOT_ADMISSION, 0 actual host/Source calls, exit 0.
- New command: `python3 -I -S -B M-test2-current-a53d8130-v3-root-bound/check-fakes.py`
- Old command: `python3 -I -S -B B/M-test2-current-a53d8130-v2/check-fakes.py`
- Old evidence: `B/r53-cw-receipts/observer/fake-results.json`
- Paths: `M-test2-current-a53d8130-v3-root-bound/check-fakes.py`, `M-test2-current-a53d8130-v3-root-bound/remote-observe.py`, `M-test2-current-a53d8130-v3-root-bound/mi-qualify.py`, `M-test2-current-a53d8130-v3-root-bound/capture.py`, `M-test2-current-a53d8130-v3-root-bound/render-argv.py`, `M-test2-current-a53d8130-v3-root-bound/mi-check.argv.json`, `M-test2-current-a53d8130-v3-root-bound/mi-observe.argv.json`
- IDs (105):

  - `connected-positive-actual-SSH-argv-and-remote-body`
  - `R53-actual-body-and-wrapper-missing-pre-prep-continues-with-anchor`
  - `R53-absence-retained-on-later-utility-refusal`
  - `no-private-lock-path-or-unknown-comm-output`
  - `Docker-held-no-client-call-even-positive`
  - `Docker-host-context-locality-cannot-be-inferred`
  - `unverified-Docker-context-test3-no-client-or-env-access`
  - `SSH-warning-refusal-safe-class-all-bytes-withheld`
  - `remote-host`
  - `remote-boot`
  - `remote-existing`
  - `remote-link`
  - `remote-collision`
  - `remote-unknown`
  - `remote-race`
  - `managed-2775-remains-factual`
  - `C1-actual-main-cpu-unknown`
  - `C1-actual-main-cpu-boolean`
  - `C1-actual-main-cpu-negative`
  - `C1-actual-main-cpu-overflow`
  - `C1-actual-main-cpu-text`
  - `C1-actual-main-cpu-container`
  - `C1-actual-main-page-unknown`
  - `C1-actual-main-total-negative`
  - `C1-actual-main-available-negative`
  - `C1-actual-main-product-overflow`
  - `C1-actual-main-invalid-factors-cannot-cancel`
  - `C1-actual-main-affinity-unknown`
  - `C1-actual-main-os-control`
  - `C1-actual-main-arch-unknown`
  - `C1-actual-main-disk-negative`
  - `C1-actual-main-disk-factor-boolean`
  - `C1-actual-main-disk-product-overflow`
  - `C1-actual-main-resource-error-withheld`
  - `C1-host-shape-uid-boolean`
  - `C1-host-shape-gid-unknown`
  - `C1-host-shape-groups-bound`
  - `C1-host-shape-group-negative`
  - `C1-path-shape-keeps-host`
  - `C1-path-shape-keeps-earlier-three-paths`
  - `S1-actual-main-unknown-safe-names-before-bun`
  - `S1-actual-main-all-exact-names-and-64-character-unknown`
  - `S1-actual-main-refuse-bad-pid`
  - `S1-actual-main-refuse-bad-ppid`
  - `S1-actual-main-refuse-pid-bound`
  - `S1-actual-main-refuse-negative-pid`
  - `S1-actual-main-refuse-control`
  - `S1-actual-main-refuse-tab-name`
  - `S1-actual-main-refuse-empty-name`
  - `S1-actual-main-refuse-name-bound`
  - `S1-actual-main-refuse-banner`
  - `S1-actual-main-refuse-unknown-then-banner`
  - `utility-refusal`
  - `utility-timeout`
  - `utility-oversize`
  - `utility-unsafe-stderr`
  - `utility-banner`
  - `transport-hostkey-one-call-no-retry`
  - `transport-unsafe-one-call-no-retry`
  - `transport-timeout-one-call-no-retry`
  - `transport-oversize-one-call-no-retry`
  - `transport-banner-one-call-no-retry`
  - `process-shape-or-bound-520`
  - `process-shape-or-bound-4`
  - `process-shape-or-bound-9`
  - `process-shape-or-bound-160000`
  - `empty-inventory-not-admission`
  - `remote-semantic-false-leaf`
  - `remote-semantic-missing-parents`
  - `remote-semantic-new-field`
  - `remote-semantic-native-pass`
  - `remote-semantic-wrong-host`
  - `strict-hop-30-BatchMode=yes`
  - `strict-hop-30-StrictHostKeyChecking=yes`
  - `strict-hop-30-UpdateHostKeys=no`
  - `strict-hop-30-ForwardAgent=no`
  - `strict-hop-30-ConnectionAttempts=1`
  - `strict-hop-30-ConnectTimeout=10`
  - `strict-hop-30-ControlMaster=no`
  - `strict-hop-30-ControlPath=none`
  - `strict-hop-23-BatchMode=yes`
  - `strict-hop-23-StrictHostKeyChecking=yes`
  - `strict-hop-23-UpdateHostKeys=no`
  - `strict-hop-23-ForwardAgent=no`
  - `strict-hop-23-ConnectionAttempts=1`
  - `strict-hop-23-ConnectTimeout=10`
  - `strict-hop-23-ControlMaster=no`
  - `strict-hop-23-ControlPath=none`
  - `fixed-test2-route-and-no-endpoint-overrides`
  - `exact-MI-check-command-file`
  - `exact-MI-observe-command-file`
  - `input-refusal-1`
  - `input-refusal-3`
  - `input-refusal-4`
  - `default-local-static-only`
  - `explicit-check-local-static-only`
  - `unaltered-copy-static-check`
  - `tamper-before-transport-refused`
  - `extra-population-static-refused`
  - `capture-own-inert-valid`
  - `capture-own-inert-oversize`
  - `capture-own-inert-stderr-bound`
  - `capture-own-inert-blocked-stdin`
  - `capture-unavailable`
  - `capture-io-error-safe-refusal`

## test2-observer-static

- Behaviour: Static observer check of the root-bound successor M-test2-current-a53d8130-v3-root-bound (members equal manifest.json and SHA256SUMS): state STATIC_CHECK_OK, host_calls 0, exit 0.
- New command: `python3 -I -S -B M-test2-current-a53d8130-v3-root-bound/mi-qualify.py check`
- Old command: `mi-qualify.py check`
- Old evidence: `B/M-test2-current-a53d8130-v2/mi-check.argv.json`
- Paths: `M-test2-current-a53d8130-v3-root-bound/mi-qualify.py`, `M-test2-current-a53d8130-v3-root-bound/manifest.json`, `M-test2-current-a53d8130-v3-root-bound/SHA256SUMS`
- IDs (1):

  - `STATIC_CHECK_OK`

## closure-pins

- Behaviour: Every packet member equals its SHA256SUMS row (M-native-a53d8130-v2: packet-sha256.json); the R66 kit manifest equals rebind_builder EXPECTED_M_MANIFEST and every manifest files{} pin.
- New command: `(in-test sha256 over committed bytes)`
- Old command: `preservation.py / Root packet-pin receipts (scratch before-images)`
- Old evidence: `B/r66-binding-evidence/preservation.py; r60-root-m1-checks member_* cases; r56/r59 packet-pins`
- Paths: `*/SHA256SUMS`, `M-native-a53d8130-v2/packet-sha256.json`
- IDs (8):

  - `M-native-recovery-a53d8130-r66`
  - `M-native-recovery-a53d8130-v1`
  - `M-native-a53d8130-v2`
  - `M-qualification-a53d8130-r59`
  - `M-context-diagnostic-a53d8130-r60`
  - `M-recovery-facts-a53d8130-v3`
  - `M-test2-current-a53d8130-v2`
  - `r66-kit-manifest-equals-builder-constant`

## v1-check-fakes

- Behaviour: v1 connected fakes: Retained legacy R53 fakes (no per-case R66 successor established; see check-map.md v1 successor map). Fake-only: no native, admission or R credit. Receipt kind OWN_CONNECTED_FAKES_NOT_ADMISSION, passed equals the control count, 0 actual host/Source/network calls, exit 0.
- New command: `python3 -I -S -B M-native-recovery-a53d8130-v1/check-fakes.py`
- Old command: `python3 -I -S -B B/M-native-recovery-a53d8130-v1/check-fakes.py`
- Old evidence: `r53-f1-cw/native/results.json`
- Paths: `M-native-recovery-a53d8130-v1/check-fakes.py`, `M-native-recovery-a53d8130-v1/recovery.py`, `M-native-recovery-a53d8130-v1/host.py`, `M-native-recovery-a53d8130-v1/remote-read.py`, `M-native-recovery-a53d8130-v1/bridge.py`, `M-native-recovery-a53d8130-v1/exec-prologue.py`
- IDs (55):

  - `public-prepare-private-one-record-and-new-attempt-collision`
  - `public-functional-launch-after-injected-genuine-fact-contracts-no-duplicate`
  - `public-unaccepted-factual-admission-no-child-or-Source-import`
  - `public-live-status-no-write-no-lock-no-terminating-effects`
  - `public-stop-transitive-grace-positive-live-running`
  - `public-stop-transitive-grace-refused-status`
  - `public-stop-transitive-grace-unknown-early-stage`
  - `public-stop-transitive-grace-reused-remote-owner`
  - `public-stop-three-record-bound-authorities-ordered-and-no-repeat`
  - `original-CI-two-shards-plus-UID-and-heavy-names-bound-grace-transitive`
  - `CI-10-never-signals-ci-owner-or-claims-whole-closure`
  - `CI-12-never-signals-ci-owner-or-claims-whole-closure`
  - `remote-error-preserves-custody-and-no-auto-retry-or-raw-leak`
  - `no-group-signal-stale`
  - `no-group-signal-unknown`
  - `unknown-stage-explicit-nulls-and-producer-phase-no-false-stop`
  - `record-corruption-refused-before-effects`
  - `record-partial-json-refused-before-effects`
  - `record-mode-refused-before-effects`
  - `record-symlink-refused-before-effects`
  - `record-hardlink-refused-before-effects`
  - `stale-partial-update-and-immutable-identity-refused`
  - `stop-request-blocks-later-producer-launch-race`
  - `unrecorded-container-name-rejected`
  - `own-launch-primitive-durable-identity-before-GO-no-double-launch`
  - `durability-failure-aborts-blocked-child-no-unstaged-native`
  - `actual-remote-entry-early-live-wait-zero-terminating-commands`
  - `actual-Docker-list-local-socket-reused-name-ID-refused-no-inspection`
  - `actual-prologue-to-actual-dev2-publisher-fsync-before-ACK-before-original-exec`
  - `actual-prologue-boot-no-original-exec`
  - `actual-prologue-model-no-original-exec`
  - `actual-prologue-durability-no-original-exec`
  - `actual-prologue-timeout-no-original-exec`
  - `actual-prologue-ACK-no-original-exec`
  - `all-default-public-checks-never-load-host-bindings`
  - `actual-remote-ci-stop-wait13-before-exact-original-authority`
  - `actual-remote-docker-stop-wait13-before-exact-original-authority`
  - `actual-dev2-group-signal-guard-refuses-caller-shared-session`
  - `actual-Host-spawn-owns-session-and-preserves-original-argv`
  - `F1-connected-70000000-byte-runtime-launch-producer-status-all-stop`
  - `F1-connected-hardlinked-runtime-launch-producer-status-all-stop`
  - `F1-connected-128MiB-boundary-hardlinked-runtime`
  - `F1-connected-large-hardlinked-wait-0-zero-termination`
  - `F1-connected-large-hardlinked-wait-11-zero-termination`
  - `F1-connected-large-hardlinked-wait-None-zero-termination`
  - `F1-connected-runtime-over128MiB-refused-before-termination`
  - `F1-connected-runtime-unsafe-owner-refused-before-termination`
  - `F1-connected-runtime-unsafe-mode-refused-before-termination`
  - `F1-connected-runtime-nonexecutable-refused-before-termination`
  - `F1-connected-runtime-symlink-refused-before-termination`
  - `F1-connected-runtime-zero-links-refused-before-termination`
  - `F1-connected-runtime-Source-hardlink-refused-before-termination`
  - `native-launch-default-check-and-invalid-argv-no-host`
  - `native-status-default-check-and-invalid-argv-no-host`
  - `native-stop-default-check-and-invalid-argv-no-host`

## v1-check-adapter

- Behaviour: v1 TS adapter fakes: Retained legacy R53 fakes (no per-case R66 successor established; see check-map.md v1 successor map). Fake-only: no native, admission or R credit. Receipt kind OWN_CONNECTED_FAKES_NOT_ADMISSION, passed equals the control count, 0 actual Source imports/host calls, exit 0.
- New command: `bun --no-env-file --config=/dev/null M-native-recovery-a53d8130-v1/check-adapter.ts`
- Old command: `bun B/M-native-recovery-a53d8130-v1/check-adapter.ts`
- Old evidence: `r53-cw-receipts/native/adapter.json`
- Paths: `M-native-recovery-a53d8130-v1/check-adapter.ts`, `M-native-recovery-a53d8130-v1/native-api.ts`, `M-native-recovery-a53d8130-v1/exec-prologue.py`
- IDs (5):

  - `actual-exported-entry-adapter-fake-SourceAPI-original-prep-SCP-collect-unchanged`
  - `original-date-expression-once-control-FDs-and-durable-before-GO`
  - `second-launch-dispatch-refused`
  - `exact-original-launch-shape-model-path-no-extra-command`
  - `wrong-root-partial-EOF-ACK-loss-no-false-confirmation-no-retry`

## v1 to R66 successor map

The R53 v1 kit (`M-native-recovery-a53d8130-v1`) has 60 own fake cases: 55 in check-fakes.py and 5 in check-adapter.ts. Their IDs share no name with the R66 inventory (37 check-fakes, 22 check-adapter), and no per-case R66 successor with equivalent properties has been established in review. Each v1 case is therefore retained and still runs, unchanged, as its own test in the runners above; none is dropped and none is mapped by assumption. A later reviewed per-case equivalence may replace a retained case only by naming the R66 case ID and the property both prove. No v1, old D or M result gives native or R credit.

| v1 case | R66 successor | Disposition |
|---|---|---|
| `check-fakes:public-prepare-private-one-record-and-new-attempt-collision` | none established | retained: v1-check-fakes |
| `check-fakes:public-functional-launch-after-injected-genuine-fact-contracts-no-duplicate` | none established | retained: v1-check-fakes |
| `check-fakes:public-unaccepted-factual-admission-no-child-or-Source-import` | none established | retained: v1-check-fakes |
| `check-fakes:public-live-status-no-write-no-lock-no-terminating-effects` | none established | retained: v1-check-fakes |
| `check-fakes:public-stop-transitive-grace-positive-live-running` | none established | retained: v1-check-fakes |
| `check-fakes:public-stop-transitive-grace-refused-status` | none established | retained: v1-check-fakes |
| `check-fakes:public-stop-transitive-grace-unknown-early-stage` | none established | retained: v1-check-fakes |
| `check-fakes:public-stop-transitive-grace-reused-remote-owner` | none established | retained: v1-check-fakes |
| `check-fakes:public-stop-three-record-bound-authorities-ordered-and-no-repeat` | none established | retained: v1-check-fakes |
| `check-fakes:original-CI-two-shards-plus-UID-and-heavy-names-bound-grace-transitive` | none established | retained: v1-check-fakes |
| `check-fakes:CI-10-never-signals-ci-owner-or-claims-whole-closure` | none established | retained: v1-check-fakes |
| `check-fakes:CI-12-never-signals-ci-owner-or-claims-whole-closure` | none established | retained: v1-check-fakes |
| `check-fakes:remote-error-preserves-custody-and-no-auto-retry-or-raw-leak` | none established | retained: v1-check-fakes |
| `check-fakes:no-group-signal-stale` | none established | retained: v1-check-fakes |
| `check-fakes:no-group-signal-unknown` | none established | retained: v1-check-fakes |
| `check-fakes:unknown-stage-explicit-nulls-and-producer-phase-no-false-stop` | none established | retained: v1-check-fakes |
| `check-fakes:record-corruption-refused-before-effects` | none established | retained: v1-check-fakes |
| `check-fakes:record-partial-json-refused-before-effects` | none established | retained: v1-check-fakes |
| `check-fakes:record-mode-refused-before-effects` | none established | retained: v1-check-fakes |
| `check-fakes:record-symlink-refused-before-effects` | none established | retained: v1-check-fakes |
| `check-fakes:record-hardlink-refused-before-effects` | none established | retained: v1-check-fakes |
| `check-fakes:stale-partial-update-and-immutable-identity-refused` | none established | retained: v1-check-fakes |
| `check-fakes:stop-request-blocks-later-producer-launch-race` | none established | retained: v1-check-fakes |
| `check-fakes:unrecorded-container-name-rejected` | none established | retained: v1-check-fakes |
| `check-fakes:own-launch-primitive-durable-identity-before-GO-no-double-launch` | none established | retained: v1-check-fakes |
| `check-fakes:durability-failure-aborts-blocked-child-no-unstaged-native` | none established | retained: v1-check-fakes |
| `check-fakes:actual-remote-entry-early-live-wait-zero-terminating-commands` | none established | retained: v1-check-fakes |
| `check-fakes:actual-Docker-list-local-socket-reused-name-ID-refused-no-inspection` | none established | retained: v1-check-fakes |
| `check-fakes:actual-prologue-to-actual-dev2-publisher-fsync-before-ACK-before-original-exec` | none established | retained: v1-check-fakes |
| `check-fakes:actual-prologue-boot-no-original-exec` | none established | retained: v1-check-fakes |
| `check-fakes:actual-prologue-model-no-original-exec` | none established | retained: v1-check-fakes |
| `check-fakes:actual-prologue-durability-no-original-exec` | none established | retained: v1-check-fakes |
| `check-fakes:actual-prologue-timeout-no-original-exec` | none established | retained: v1-check-fakes |
| `check-fakes:actual-prologue-ACK-no-original-exec` | none established | retained: v1-check-fakes |
| `check-fakes:all-default-public-checks-never-load-host-bindings` | none established | retained: v1-check-fakes |
| `check-fakes:actual-remote-ci-stop-wait13-before-exact-original-authority` | none established | retained: v1-check-fakes |
| `check-fakes:actual-remote-docker-stop-wait13-before-exact-original-authority` | none established | retained: v1-check-fakes |
| `check-fakes:actual-dev2-group-signal-guard-refuses-caller-shared-session` | none established | retained: v1-check-fakes |
| `check-fakes:actual-Host-spawn-owns-session-and-preserves-original-argv` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-70000000-byte-runtime-launch-producer-status-all-stop` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-hardlinked-runtime-launch-producer-status-all-stop` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-128MiB-boundary-hardlinked-runtime` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-large-hardlinked-wait-0-zero-termination` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-large-hardlinked-wait-11-zero-termination` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-large-hardlinked-wait-None-zero-termination` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-runtime-over128MiB-refused-before-termination` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-runtime-unsafe-owner-refused-before-termination` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-runtime-unsafe-mode-refused-before-termination` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-runtime-nonexecutable-refused-before-termination` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-runtime-symlink-refused-before-termination` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-runtime-zero-links-refused-before-termination` | none established | retained: v1-check-fakes |
| `check-fakes:F1-connected-runtime-Source-hardlink-refused-before-termination` | none established | retained: v1-check-fakes |
| `check-fakes:native-launch-default-check-and-invalid-argv-no-host` | none established | retained: v1-check-fakes |
| `check-fakes:native-status-default-check-and-invalid-argv-no-host` | none established | retained: v1-check-fakes |
| `check-fakes:native-stop-default-check-and-invalid-argv-no-host` | none established | retained: v1-check-fakes |
| `check-adapter:actual-exported-entry-adapter-fake-SourceAPI-original-prep-SCP-collect-unchanged` | none established | retained: v1-check-adapter |
| `check-adapter:original-date-expression-once-control-FDs-and-durable-before-GO` | none established | retained: v1-check-adapter |
| `check-adapter:second-launch-dispatch-refused` | none established | retained: v1-check-adapter |
| `check-adapter:exact-original-launch-shape-model-path-no-extra-command` | none established | retained: v1-check-adapter |
| `check-adapter:wrong-root-partial-EOF-ACK-loss-no-false-confirmation-no-retry` | none established | retained: v1-check-adapter |

## test2 observer successor

Written by `generate-bindings.py pin-observer-successor`. `M-test2-current-a53d8130-v3-root-bound` is the versioned, root-bound successor of `M-test2-current-a53d8130-v2` (its origin, kept byte-identical). Its argv templates `mi-check.argv.json` and `mi-observe.argv.json` name `mi-qualify.py` only as `{PACKET_ROOT}/mi-qualify.py`; `M-test2-current-a53d8130-v3-root-bound/render-argv.py` is the one render step, binding that member to the folder where `check-fakes.py` runs. `manifest.json` and `SHA256SUMS` pin the unrendered bytes; the check-fakes receipt records each rendered argv and its sha256.

| Runner | Old | New |
|---|---|---|
| test2-observer-fakes | `M-test2-current-a53d8130-v2/check-fakes.py` | `M-test2-current-a53d8130-v3-root-bound/check-fakes.py` |
| test2-observer-static | `M-test2-current-a53d8130-v2/mi-qualify.py` | `M-test2-current-a53d8130-v3-root-bound/mi-qualify.py` |

The runners keep their IDs (105 and 1). The 9 root-bound negatives below run in the same check-fakes run (`M-test2-current-a53d8130-v3-root-bound/check-fakes.py receipt root_bound_controls[]`), each as one test named `test2-observer-root-bound <id>`. They are counted as `registry.successor_controls`, outside the legacy and retained totals.

| ID | Behaviour |
|---|---|
| `wrong-full-path` | the argv rendered for another full root, with the same flags and arguments, fails exact full-argv equality |
| `same-basename-elsewhere` | the argv rendered for a folder of the same name under another parent (same mi-qualify.py basename and suffix) fails exact full-argv equality |
| `unrendered-argv` | the checked-in template, with its {PACKET_ROOT} member, fails exact full-argv equality |
| `partially-rendered-argv` | a template with only the placeholder name replaced (braces kept) or with only the packet folder name rendered (a relative path) fails exact full-argv equality |
| `wrong-flag` | -E in place of -I, and -S in place of -B, each fail exact full-argv equality |
| `missing-flag` | dropping -I, and dropping -B, each fail exact full-argv equality |
| `extra-argument` | an appended argument, and a repeated first argument, each fail exact full-argv equality |
| `missing-argument` | dropping the last argument, and dropping every argument, each fail exact full-argv equality |
| `reordered-arguments` | swapping -I and -B, and swapping the mi-qualify.py path with the first argument, each fail exact full-argv equality |

## Map integrity

`tests/test2-acceptance.test.ts` checks the map itself before any runner: every runner has a count, each count equals its ID population, IDs are unique within a runner and as test names, the legacy runners total exactly 1053 and the retained v1 runners 60 (`registry` in check-map.json), and every runner has a handler.

## Obsolete controls and their replacements

- `mutation-r66/run-check.sh, mutation-r64/run-check.sh, mutation-r64/run-tsmut.sh` → runners r66-check-fakes, r66-check-adapter, r66-static, r66-tsc, rebind-controls, rebind-default-plan, r66-mutation, b2-mutation, ts-mutation, regeneration. Scratch custody drivers (fixed B/K/E paths, before-image copies, RAW-SHA256). The commit-derived test runs the same commands on a private copy of the committed tree; custody is the commit itself plus closure-pins.
- `r66-binding-evidence/preservation.py` → closure-pins + regeneration. Compared the scratch kit to a scratch before-image and the R64 kit. Equivalent control: committed kit bytes equal manifest/EXPECTED_M_MANIFEST and regenerate byte-identically from committed inputs.
- `r60 Root packet/before-image controls (r60-root-m1-checks receipt cases before_image_*, frozen_470, static_receipt_*)` → closure-pins (member_* and SHA256SUMS rows), r60-check-diagnostic, r60-diagnostic-static. Before-image and receipt cases checked scratch custody, not packet behaviour.
- `rebind_builder.py hand-supplied R identity record (source.identity typed by Root/MI)` → tests/test2-generate-bindings.test.ts over generate-bindings.py. R identity is now derived from the commit; decisions files that type derived values are refused (TYPED_DERIVED_INPUT).
- `M-native-recovery-a53d8130-v1 check-fakes.py / check-adapter.ts (R53 round)` → runners v1-check-fakes (55) and v1-check-adapter (5), retained and run as legacy fakes. No per-case R66 successor with equivalent properties has been established, so each v1 case keeps running unchanged on the private copy. The R66 check-fakes still allowlist (recovery.py) and pin (SHA256SUMS) the v1 bytes as BASE data. Fake-only: no native credit from v1, old D or M.

## Producer and generator controls (tests/test2-bootstrap.test.ts, tests/sched-lanes.test.ts)

New controls for the exact-R bootstrap producer, the R59 dev2 receipt route, native qualification and attach, admission and sealing. They add to, and do not replace, the mapped legacy and retained IDs above. RUNID-SRC-02..05 run in the existing tests/sched-lanes.test.ts collab1 fixture; every other row runs in tests/test2-bootstrap.test.ts. That file's control-map test compares its declared control registry with its rows, requires each RUNID-SRC title exactly once in tests/sched-lanes.test.ts and the registry count (83) to equal the rows, so a filtered run of some controls still passes.

| ID | Behaviour |
|---|---|
| BOOT-POS-01 | committed bootstrap.py validate accepts a complete FAKE attempt and names job, packet_seal, context_seal; its bytes equal the generator-written AUTHORITY record |
| DEV2-POS-01 | dev2 facts are the exact R59 collector receipt (argv, exit 0, empty stderr, trusted-admin-configured-v1 manifest and kit-frozen collector sha, old-capture M source map binding); test2 consumes only host.boot_uuid and records its path targets as M residue checks |
| NAT-POS-01 | qualify-native runs the committed producer over the generation's own R wrapper and binds five tools plus the existing source-inputs.json by [dev, ino, uid, nlink, mode] and sha256 and the Source [dev, ino]; the inode is unchanged after qualification, attach-native and admit |
| NAT-NEG-01 | a source-inputs.json replaced by a same-bytes copy (new inode) is refused at attach-native as NATIVE_ACCEPTANCE:source_map_identity |
| NAT-NEG-02 | native acceptance is no generate/observe flag (ARGV) and an attached generation is never re-qualified (NATIVE_ALREADY_ATTACHED) |
| GEN-POS-01 | complete inputs give a CATALOGUE_COMPLETE R wrapper: AUTH_PIN/AUTHORITY/EXPECTED from the validated record, SOURCE = frozen work tree, NATIVE_PIN from the qualified native acceptance attached in place, START/END from decisions.window; Git-derived release receipt |
| GEN-POS-02 | complete inputs give a binding and four vectors naming the sealed kit root and binding path beside the generation; operator Python from the R59 dev2 receipt; only MI decisions missing; seven gates UNESTABLISHED, operational HELD |
| ADM-POS-01 | admit reproduces every byte of the selected generation and proposes admission from MI decisions alone |
| ADM-NEG-01 | admit refuses a selected generation whose bytes changed (GENERATION_NOT_REPRODUCED) |
| ADM-NEG-02 | admit refuses window/derived sections and digest-shaped approval references |
| ADM-NEG-03 | admit refuses a generation without binding/vectors |
| SEAL-NEG-01 | a missing proof or missing review decisions keep seal HELD with the names missing, no commands and nothing written |
| SEAL-NEG-02 | stale proof bindings (generation, admission), stale decision digests, current facts older than 24 h before the window and changed admission bytes are refused |
| SEAL-NEG-03 | proofs produced by MI/Root, promotion keys in a proof, wrong reviewers, digest-shaped references and REFUSED decisions are refused |
| SEAL-NEG-04 | values failing their R66 VALUE_CHECKS predicate, an interpreter other than the bound Python, an admission value other than the admitted one and socket/facts mismatch are refused |
| SEAL-NEG-05 | a populated prologue over the 98304-byte argv string limit is refused as SEAL:OVERSIZE_LITERAL |
| SEAL-POS-01 | seven proofs written by the committed producer prove.py from a FAKE test2-current receipt and FAKE MI/Root decisions, with FAKE review decisions, seal authority.py, sealed TS, assembled prologue, manifest and SHA256SUMS into the sealed kit; seal re-runs the producer (provenance_sha256 recorded) and the connected runtime-path check binds the sealed host, bridge and native-api SOURCE and native folder to the frozen Source and the generation's own native folder and pins, and the sealed host.py core() and bridge.py guarded_paths themselves resolve the authority, native, run-native.py, source-inputs.json and Source package.json paths; the populated gate, argv sizes, sealed static check and admit_operator pass for all four commands, each equal to its admitted vector; seal.json records the generated run identity (remote, treeHash, sha256) and the sealed native-api.ts passes its suffix to runCollabPart exactly once |
| PROVE-POS-01 | generate-bindings.py prove runs the committed prove.py over the FAKE test2-current receipt (argv, exit, stderr, stdout of R-test2-current-r68/observe.py), Root semantic review and MI User-permission selection, reads the generation's own source/run-identity.json (no run-tuple input), and writes seven proofs plus provenance.json naming the producer path and blob sha and the run identity sha; a rerun is byte-identical, capsule_trust names the current_facts, semantics and run identity digests, and the capsule evidence records the run remote and run identity sha |
| PROVE-NEG-01 | prove refuses a receipt without client or socket data (PROVE:OBSERVATION_SHAPE:test2-current), another boot (PROVE:TEST2_CURRENT_BOOT_NOT_BOUND), a refused, wrong-reviewer or other-client semantic review, a User permission not selected by MI and an absent decision file (DECISION_MISSING:semantic_review), writing nothing |
| RUNID-POS-01 | generate derives source/run-identity.json from R and the validated bootstrap record's nonce: suffix = sha256('cscb-r68-run-suffix-v1\0' + R + '\0' + nonce)[:16], remote cscb-sched-lanes/<R>-<suffix>, authority_sha256 the generator-written authority record; generation.json, record.json source.identity.run_suffix, the binding authority and the generated kit native-api.ts (suffix passed to runCollabPart exactly once, runAPI guard naming that suffix and treeHash once and checking before transfers and the launch handshake) agree, and treeHash equals the Source treeDigest of git archive of R extracted by tar under the test process's own umask, with no assumed mode |
| RUNID-NEG-01 | a hand-edited run identity fails generation reproduction (GENERATION_NOT_REPRODUCED); prove run_identity and seal run_identity_record both refuse another commit (RUN_IDENTITY_COMMIT), suffix or nonce (RUN_IDENTITY_DERIVATION), remote (RUN_IDENTITY_REMOTE), authority (RUN_IDENTITY_AUTHORITY) and malformed or extra-key records (MALFORMED:run-identity); seal refuses a kit native-api.ts that passes no suffix, whose runAPI guard names another treeHash or that skips the launch-handshake check (RUN_IDENTITY_NOT_IN_KIT), a capsule_trust run_tuple digest off the run identity (SEAL:CROSS:capsule_trust.run_tuple) and a capsule evidence run_remote off it (SEAL:CROSS:capsule_trust.run_remote), sealing nothing |
| RUNID-POS-02 | in an isolated Python child with another umask (077, or 027 if 077 is current), the generator's archived_tree_digest (git archive \| tar -x with Source preparationEnv) always equals the Source treeDigest of that child's own independent extraction; the child's observed lstat modes are compared with a default-profile extraction made in the test process: when they are equal (root's tar keeps the archived modes) the digest equals the generated identity's treeHash, otherwise every entry keeps its type and owner bits and has no bit of the child's mask, and the digest differs from the generated treeHash; actual modes are hashed, none assumed, no root-only skip; the unit process umask is never changed |
| RUNID-TSC-01 | the generated R kit's own native-api.ts (runAPI run guard included), check-adapter.ts and sealed-authority.generated.ts from the generation kit/ pass the same strict compile argv as test2-acceptance r66-tsc (bun --no-env-file --config=/dev/null node_modules/typescript/bin/tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler --allowImportingTsExtensions --typeRoots node_modules/@types --types bun) with no output and exit 0; the M kit's r66-tsc control is kept unchanged |
| RUNID-NEG-02 | the generated kit's runAPI, imported from a private copy with a FAKE Source API and FAKE handshake, passes the R commit, output, SOURCE and run suffix unchanged and forwards an unchanged transfer argv and one handshake when the saved record names the identity's commit, remote and treeHash; a saved record with another commit, remote or treeHash refuses before the first transfer (no call) or, when it changes after a transfer, before the launch handshake (no handshake) |
| SEAL-NEG-06 | seal re-runs the committed producer on the recorded inputs and refuses an edited proof or a hand-built producer field (PROOF_NOT_REPRODUCED), a provenance naming another producer sha (UNRECORDED_PRODUCER), absent provenance (PROOF_PROVENANCE_MISSING) and a decision input changed after production; nothing is sealed |
| SEAL-NEG-07 | the connected runtime-path check (seal.py runtime_paths) refuses a sealed recovery.py whose SOURCE is a moving checkout (SEALED_SOURCE_PATH), a native folder inside the kit (SEALED_NATIVE_FOLDER), other source map or wrapper pins (SEALED_PIN), sealed native-api.ts copies reading another map folder (SEALED_TS_NATIVE_FOLDER), another SOURCE (SEALED_TS_SOURCE_PATH) or another map count (SEALED_TS_MAP_COUNT), a sealed host.py copy with another map count (SEALED_HOST_MAP_COUNT) and a sealed bridge.py copy whose own guarded_paths reads package.json outside the Source, or substitutes or reorders a tool path at the same count (SEALED_BRIDGE_PATHS: the complete list, tool tail included, must equal the pinned native document's binding paths in the bridge's role order) |
| GEN-NEG-01 | complete observed evidence without a window stays HELD (wrapper.window missing, no binding) |
| GEN-NEG-02 | absent bootstrap evidence keeps wrapper.authority/expected/native missing and decisions withheld |
| GEN-NEG-03 | malformed, unordered, partial or pre-bootstrap windows refused |
| GEN-NEG-04 | typed originals/operator values and MI decisions in generate refused |
| GEN-NEG-05 | hand-written authority record (file or lone file in a directory) never accepted as bootstrap evidence |
| GEN-NEG-06 | attach-native refuses native acceptance with wrong paths, identity, empty external evidence, other source map bytes or a duplicated tool binding |
| GEN-NEG-07 | attempt for R refused as wrong Source for another commit |
| GEN-NEG-08 | commit without its annotated Release tag gets no release receipt (source.release_receipt missing) |
| BOOT-NEG-01 | FAKE attempt mutation failed_job refused by the generator as BOOTSTRAP:STATUS:state |
| BOOT-NEG-02 | FAKE attempt mutation bad_exit refused by the generator as BOOTSTRAP:UNIT_FAILED |
| BOOT-NEG-03 | FAKE attempt mutation failure_row refused by the generator as BOOTSTRAP:UNIT_FAILED |
| BOOT-NEG-04 | FAKE attempt mutation missing_skip refused by the generator as BOOTSTRAP:SKIP_SET |
| BOOT-NEG-05 | FAKE attempt mutation changed_skip refused by the generator as BOOTSTRAP:SKIP_SET |
| BOOT-NEG-06 | FAKE attempt mutation oom refused by the generator as BOOTSTRAP:STATUS:oom_notes |
| BOOT-NEG-07 | FAKE attempt mutation timeout refused by the generator as BOOTSTRAP:STATUS:timeout_s |
| BOOT-NEG-08 | FAKE attempt mutation wait_timed_out refused by the generator as BOOTSTRAP:WAIT |
| BOOT-NEG-09 | FAKE attempt mutation caps refused by the generator as BOOTSTRAP:STATUS:cpus |
| BOOT-NEG-10 | FAKE attempt mutation network refused by the generator as BOOTSTRAP:STATUS:network |
| BOOT-NEG-11 | FAKE attempt mutation host refused by the generator as BOOTSTRAP:STATUS:remote_host |
| BOOT-NEG-12 | FAKE attempt mutation cleanup refused by the generator as BOOTSTRAP:STATUS:cleanup_state |
| BOOT-NEG-13 | FAKE attempt mutation artifacts_truncated refused by the generator as BOOTSTRAP:RESULTS_ARTIFACTS |
| BOOT-NEG-14 | FAKE attempt mutation truncated_run_log refused by the generator as BOOTSTRAP:RUN_LOG:UNIT-EXIT |
| BOOT-NEG-15 | FAKE attempt mutation nonce_proof refused by the generator as BOOTSTRAP:NONCE_MISMATCH:proof |
| BOOT-NEG-16 | FAKE attempt mutation job_mismatch refused by the generator as BOOTSTRAP:JOB_MISMATCH:wait |
| BOOT-NEG-17 | FAKE attempt mutation proof_pins refused by the generator as BOOTSTRAP:PROOF_PINS:binary |
| BOOT-NEG-18 | FAKE attempt mutation wrong_source_proof refused by the generator as BOOTSTRAP:WRONG_SOURCE:proof |
| BOOT-NEG-19 | FAKE attempt mutation stale_packet refused by the generator as BOOTSTRAP:STALE_PACKET |
| BOOT-NEG-20 | FAKE attempt mutation context_extra refused by the generator as BOOTSTRAP:CONTEXT_POPULATION |
| BOOT-NEG-21 | FAKE attempt mutation retained_changed refused by the generator as BOOTSTRAP:RETAINED_COPY:run.log |
| BOOT-NEG-22 | FAKE attempt mutation cancelled refused by the generator as BOOTSTRAP:STATUS:cancel_requested_at |
| BOOT-NEG-23 | FAKE attempt mutation unit_summary_missing refused by the generator as BOOTSTRAP:RUN_LOG:UNIT-SUMMARY |
| BOOT-NEG-24 | FAKE attempt mutation image_malformed (public results image_id not sha256:<64 lowercase hex>) refused by the generator as BOOTSTRAP:IMAGE_ID |
| BOOT-NEG-25 | FAKE attempt mutation image_mismatch (public status and results of the same job name different image_id values) refused by the generator as BOOTSTRAP:IMAGE_ID |
| BOOT-NEG-26 | FAKE attempt mutation phase_records (more than PHASE_RECORDS_MAX wait records) refused by the generator as BOOTSTRAP:PHASE_RECORD_BOUND:wait |
| BOOT-NEG-27 | R116: absent image_id accepts with exact canonical seals and source/tree/build proof; wrong context seal still refuses as BOOTSTRAP:CONTEXT_SEAL |
| MIPH-POS-01 | mi-phase.py (static load, no phase run) exposes exactly the fixed phase order (SEL receipt with the main checkout clean at origin main, guide apply and guide commit G on the main checkout at SEL, ff b.ptr to G, README/kit commits, P, npm unpublished check, P-bound scheduler precheck, main guard, local main G to P and normal push SEL to P, main check, npm authentication, configured npm registry (SR-2.4a), Bun identity (SR-2.4b) and host agent-director gates, publish step 1 metadata and local tag R, shipped guard, exact-R bootstrap, dev2/test2 captures, generate, native, admit, prove, seal; no deletion phase), only the two wait phases repeat, the seven decisions are named files (no run-tuple decision), and the source has no shell, environment read, force, hook bypass, config change (its one config argv is the read-only `npm config get registry`), set, login, install, publish, rmtree or kit_prune, so it emits and records no environment value |
| MIPH-RUN-01 | FIXTURE throwaway repos (bare origin, main checkout, b.ptr worktree) through real local git and FAKE npm and bun: the real driver applies and commits the User-approved guide patch on the clean main checkout at SEL (G: sole parent SEL, only the guide delta), fast-forwards b.ptr to G, commits README and the frozen kit set, the guide's link target test2/README.md included (P = the kit commit on the chain SEL -> G -> README -> kit, no merge), keeps G local and unpublished (origin main stays SEL after every earlier phase) until local main fast-forwards G to P and one normal push moves origin main SEL to P, passes npm-auth, npm-registry, bun-whoami and host-ad bound to P (host-ad with the ignored FIXTURE installed agent-director manifest equal to P's package.json and bun.lock pin), commits the release on P and makes the local annotated tag R that origin lacks; the reviewed scripts/sched-lanes/collab1-part.ts and tests/sched-lanes.test.ts modifications are frozen by kit-stage and land only in the kit commit, never the README commit; every phase passes once, each intent precedes its effect, and every commit message ends once with the Co-authored-by trailer |
| MIPH-NPM-01 | the pure npm_versions_absent check passes a UTF-8 JSON version list (or npm's single string) of at most 1 MiB accepted bytes without 0.20.1, and refuses 0.20.1 present (VERSION_ALREADY_PUBLISHED), malformed or non-UTF-8 output (NPM_VIEW_MALFORMED), an empty, object, non-string or non-version entry (NPM_VIEW_SHAPE), any nonzero exit including E404 (NPM_VIEW_EXIT) and an answer over 1 MiB (NPM_VIEW_OVERSIZE: the bound limits the bytes accepted after capture, not the capture itself); an error is never absence |
| MIPH-NPM-02 | npm-unpublished runs FAKE npm with exactly `view claude-slack-channel-bots versions --json --registry=https://registry.npmjs.org/` through the real dispatcher, intent first, which captures the whole answer before the post-check applies the 1 MiB accepted-bytes bound; an absent version passes, a present or malformed answer STOPs, and a FAKE nonzero exit is recorded as EXITED and returned as the driver's exit unchanged |
| MIPH-NEG-01 | a passed phase is refused as PHASE_ALREADY_RUN_NEVER_REPLAY with records unchanged, an existing record file is refused by O_EXCL, and a launch failure keeps its intent, records LAUNCH_FAILED and STOPs the next phase |
| MIPH-NEG-02 | a prior failed record, a prior intent without a result (UNCERTAIN_NEVER_REPLAY) or a missing prior record (PRIOR_INCOMPLETE) refuses the next phase and writes nothing; an uncertain phase is never retried |
| MIPH-NEG-03 | a repeatable wait phase stops at WAIT_MAX records (PHASE_RECORD_BOUND), after a terminal record (PHASE_COMPLETE) and on a record numbering gap (RECORD_GAP), writing nothing |
| MIPH-NEG-04 | a missing User OK decision keeps guide-apply HELD with nothing recorded, while a guide patch off the reviewed bytes is a recorded STOP_BEFORE_EFFECT with no intent that STOPs the next phase |
| MIPH-NEG-05 | a dirty main checkout before main-guard is a STOP_BEFORE_EFFECT (MAIN_CHECKOUT_NOT_CLEAN); origin main moved after selection fails main-guard as MAIN_MOVED_SINCE_SELECTION, and a normal push racing a new origin commit records git's nonzero exit, leaves origin at the racing commit and STOPs main-verify |
| MIPH-NEG-06 | local-main refuses a dirty main checkout (MAIN_CHECKOUT_NOT_CLEAN, STOP_BEFORE_EFFECT) and a local main other than the guide commit G (LOCAL_MAIN_NOT_GUIDE) before any fast-forward; main is never moved to P |
| MIPH-NEG-07 | guide-commit refuses a staged guide blob in the main checkout off the frozen expected blob (GUIDE_STAGE_NOT_EXPECTED) and then commits the frozen one; kit-stage refuses an extra untracked file (KIT_PRE_STATE_NOT_KIT_ONLY) and kit-commit a staged kit mode, blob or extra entry off the frozen [mode, blob, path] set (KIT_STAGE_NOT_EXPECTED); under repo-local core.abbrev=8 the shared raw_diff returns full 40-hex blob IDs, and the real guide-commit precondition accepts the exact full row and refuses a wrong old or new blob, mode, path or staged D (raw-diff-regression.py, seven cases) |
| MIPH-GUIDE-01 | guide-apply refuses a dirty main checkout (MAIN_CHECKOUT_NOT_CLEAN) and an origin main moved off SEL (MAIN_MOVED_SINCE_SELECTION), then stages the patch in the main checkout at SEL with b.ptr unmoved; guide-commit refuses a moved origin main and commits G: sole parent SEL, one commit, only M docs/testing-guide.md, origin main still SEL and b.ptr unmoved; ff-bptr refuses a dirty main checkout or a moved origin main and then moves b.ptr to G; readme-commit refuses once local main has moved off G (LOCAL_MAIN_NOT_GUIDE) |
| MIPH-GATE-01 | host-ad and release-version refuse before npm-auth has passed (PRIOR_INCOMPLETE:npm-auth) and npm-auth refuses when origin main is not P (MAIN_NOT_P); through the real dispatcher, intent first, FAKE npm runs exactly `whoami --registry=https://registry.npmjs.org/` and FAKE bun exactly `scripts/ad-version-check.ts patch`, each intent binding P = b.ptr = local main = origin main; a FAKE npm exit 1 and a FAKE agent-director check exit 15 are recorded as EXITED, returned as the driver's exit and STOP the next phase (host-ad, release-version); a multi-line whoami answer (NPM_AUTH_SHAPE) or an exit-0 answer without the SR-2.5 pass line (HOST_AD_PASS_LINE) STOPs; one whoami line, and, after npm-registry and bun-whoami pass, the pass line with a NOTE on stderr, pass |
| MIPH-NEG-08 | readme-commit refuses an unmodified or other-bytes scripts/sched-lanes/collab1-part.ts (HELPER_NOT_REVIEWED_BYTES) or tests/sched-lanes.test.ts (SCHED_TEST_NOT_REVIEWED_BYTES) and any other tracked change, another tracked test included (README_PRE_STATE); kit-stage refuses another tracked change (KIT_PRE_STATE_NOT_KIT_ONLY), other helper or test bytes (HELPER_NOT_REVIEWED_BYTES, SCHED_TEST_NOT_REVIEWED_BYTES) and a mode change of either path (SCHED_TEST_MODE_CHANGED); with exactly the reviewed bytes the kit commit carries M scripts/sched-lanes/collab1-part.ts and M tests/sched-lanes.test.ts only and leaves the worktree clean |
| MIPH-AD-01 | host-ad refuses before the agent-director check runs (STOP_BEFORE_EFFECT, no intent, FAKE bun never started, release-version STOPPED) unless the installed client manifest node_modules/agent-director/package.json is exactly the version P pins: a pure check over FIXTURE commit objects refuses a range, missing or malformed package.json pin (INSTALLED_AD_NOT_LOCKED:package_pin), a bun.lock whose workspace or resolved entry differs, is missing or is not UTF-8 (INSTALLED_AD_NOT_LOCKED:lock_pin), and a missing (installed_missing), malformed or other-name (installed_malformed) or other-version installed manifest such as 0.9.0-rc.3 against a 0.9.0 lock (installed_version); with all three equal host-ad passes and its intent freezes package_json_pin, bun_lock_pin, installed_version and installed_path; nothing is installed and no client runs |
| MIPH-GATE-02 | npm-registry (SR-2.4a: FAKE npm runs exactly `config get registry`) and bun-whoami (SR-2.4b: FAKE bun runs exactly `pm whoami`) run after npm-auth and before host-ad and release-version, bound to P = b.ptr = local main = origin main; bun-whoami, host-ad and release-version refuse before npm-registry has passed (PRIOR_INCOMPLETE:npm-registry), npm-registry refuses when origin main is not P (MAIN_NOT_P); after removing every whitespace character only https://registry.npmjs.org with or without its trailing slash passes, so another or look-alike registry STOPs (NPM_REGISTRY_NOT_CANONICAL); a FAKE nonzero exit of either is recorded as EXITED, returned as the driver's exit and STOPs the next phase; the registry answer is recorded only as its byte count and sha256 (no stdout or stderr file), and each intent precedes its effect |
| MIPH-SEL-01 | FIXTURE throwaway repos: the real select-main phase runs the committed shipped-bytes.py select-main over the b.ptr worktree on a clean main checkout at the just-fetched origin main, writes R_FORMATION_RECEIPT_V1 once (ref refs/remotes/origin/main, the fetched commit and its tree, the producer's own sha256), derives SEL = that commit, refuses a replay (PHASE_ALREADY_RUN_NEVER_REPLAY), and the next real phase guide-apply consumes that SEL and passes |
| MIPH-SEL-02 | select-main refuses before any receipt a dirty main checkout (MAIN_CHECKOUT_NOT_CLEAN, STOP_BEFORE_EFFECT) and a local main ahead of, behind or diverged from the just-fetched origin main (LOCAL_MAIN_NOT_ORIGIN), each after a real fetch-main; the refusal STOPs guide-apply and no formation receipt is written |
| MIPH-LINK-01 | candidate-p requires the guide patch's link target tests/release-acceptance/test2/README.md as an ordinary file (blob, mode 100644 or 100755) committed in P: over FIXTURE commit objects it is refused when absent, a directory, a symlink or a gitlink; through the real route a kit commit without it makes candidate-p fail (GUIDE_LINK_TARGET_NOT_IN_P) and STOPs npm-unpublished |
| RUNID-SRC-01 | Source runCollabPart refuses a supplied run suffix that is not 16 lowercase hex (uppercase, short, non-hex, empty) as invalid arguments before any output directory, failure file, archive or transfer call |
| RUNID-SRC-02 | Source runCollabPart with a supplied suffix (real collab1 fixture, FAKE transport) saves remote cscb-sched-lanes/<commit>-<suffix> and every one of the five transfer argv names that remote and no other |
| RUNID-SRC-03 | Source runCollabPart without a supplied suffix keeps the default fresh random 16-hex suffix: two fresh runs save different remotes and each run's five transfer argv name only its own remote |
| RUNID-SRC-04 | a resume with the same supplied suffix keeps the saved state, collects from the saved remote and dispatches no second launch |
| RUNID-SRC-05 | a resume with another supplied suffix refuses (collab1 resume identity differs) before any transfer, leaves collab1-state.json byte-identical and writes the failure record |
| BOOT-REF-01 | the retained real v5 reference scheduler outputs, logs and proof pass bootstrap.py check_evidence (70220 tests, 25 skips, image_id null as not in public outputs); facts only, no authority or credit |
| DEV2-NEG-01 | the retired ADMIN-DOMAIN route (capture-facts.py, --attest-admin-domain-v1, ADMIN-DOMAIN policy) and legacy v3 fact documents are refused |
| DEV2-NEG-02 | a dev2 receipt off the exact collector argv, with nonzero exit or stderr, another M source map binding, a root uid or an extra receipt file is refused |
