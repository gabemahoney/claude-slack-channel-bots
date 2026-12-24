# shellcheck shell=bash
# tests/integration/lib/scenario.sh — shared helper for the docker integration
# scenario scripts (test-5 onwards, and test-0-fmk-harness-self-check).
# Sourced, never run:
#
#   #!/usr/bin/env bash
#   set -euo pipefail
#   TEST_NAME="test-N-<short-name>"
#   # shellcheck source=lib/scenario.sh
#   source "$(dirname "$0")/lib/scenario.sh"
#
# (tests/integration/.shellcheckrc lets `shellcheck` follow that directive
# without -x, so the helper's globals count as used.)
#
# Runs only inside the cscb-ci container (tests/runner.sh, via /ci), after
# Test 1 installed the package into /test-repo. Never source it on a dev box:
# its first step checks for the image marker /etc/cscb-ci-image and, when it
# is absent, prints `FAIL: <test>: refused: /etc/cscb-ci-image is absent …`
# and exits 1, before it makes a scratch root, picks a port or sets a trap.
#
# Two modes, chosen by the script's name:
# - fmk mode, for every script whose TEST_NAME carries `-fmk-` (test-13 to
#   test-28, and test-0-fmk-harness-self-check): the scenario gets its own
#   HOME, agent-director install and store, and tmux server, all under
#   SCENARIO_ROOT, with the agent-director shim in front of the binary (see
#   "fmk mode" below);
# - shared mode, for every other script (test-5 to test-12, test-29 and test-30):
#   HOME, PATH, the agent-director store and the tmux server stay the
#   container's, as the scripts found them, and no shim is installed (test-12
#   checks where the hook commands resolve). The exception is test-30, which
#   swaps HOME per layout (a fresh directory under SCENARIO_ROOT for each) and
#   links the container's `$HOME/.config/agent-director` into it.
#
# What sourcing does, in both modes:
# - refuses outside a cscb-ci image (above);
# - sets TEST_NAME from the script's file name when the script did not;
# - exports CSCB_PKG_DIR, the installed package under test
#   (`$SCENARIO_REPO/node_modules/claude-slack-channel-bots`), which the value
#   printer and the drivers read;
# - makes the scenario's scratch root (SCENARIO_ROOT, `mktemp -d` under /tmp,
#   exported, so every process the scenario starts carries it in its
#   environment) and a first state dir under it, exported as SLACK_STATE_DIR,
#   so the scenario never touches the default state dir (~/.config/claude-slack-channel-bots) or another
#   script's state (a fresh state dir has no config.json.last-applied);
# - in fmk mode, sets up the scenario's HOME, tmux, PATH and agent-director
#   install (see "fmk mode");
# - picks a free port (SCENARIO_PORT; never 3100, which Tests 1-3's server
#   keeps) for the scenario's config to name;
# - sets SCENARIO_TAG ("t<N>" from TEST_NAME). Persona names in the
#   shared-mode scripts must be unique across those scripts, since every
#   shared-mode script shares one HOME and one agent-director store: build
#   them from the tag (for example "${SCENARIO_TAG}_alpha");
# - installs an EXIT trap that stops every server the scenario started, kills
#   every process it registered with `track_pid`, in fmk mode stops the
#   scenario's tmux server and runs the closing enforcement (see "Closing
#   assertions"), runs the `on_exit` hooks, prints bounded redacted server,
#   original AD shim, AD trail and original shim `.ends` blocks on failure
#   unless SCENARIO_LOG_TAIL_LINES=0, and removes SCENARIO_ROOT. See
#   tests/README.md, Scenario helper, for retention details. The trap signals
#   only a process that is still the scenario's own (see "PIDs" below).
#
# fmk mode. Sourcing also:
# - exports HOME as SCENARIO_HOME, `$SCENARIO_ROOT/home`, so no step reads or
#   writes the container user's own ~/.config/agent-director;
# - exports TMUX_TMPDIR as `$SCENARIO_ROOT/tmux` and unsets TMUX and
#   TMUX_PANE, so every tmux client the scenario's processes start talks to
#   the scenario's own tmux server;
# - exports a PATH that starts with the scenario's bin directory
#   (SCENARIO_BIN, `$SCENARIO_ROOT/bin`), in which `claude` is a copy of
#   fixtures/stub-claude.sh, with a copy of its MCP session client
#   fixtures/stub-mcp-session.ts beside it (see "Stub workers"), and in which
#   the stub's mode selections (`stub_mode`), report-in delay settings
#   (`stub_report_delay`) and a lingering stub's marker (`stub_release`) are
#   kept, followed by the
#   container's PATH without every
#   directory that holds an `agent-director` (the image's default binary's
#   own directory among them) and without relative or empty entries. bun's
#   directory stays. No process of the scenario finds an agent-director on
#   PATH: the client finds the scenario HOME's at its standard path;
# - installs agent-director into the scenario HOME behind the shim
#   (fixtures/agent-director-shim.sh): by default the release, through its
#   install.sh (`install_ad_release`), which creates the HOME's store with its
#   store id and installs agent-director-admin, behind the same shim, at
#   $HOME/.config/agent-director/admin/agent-director-admin; or, for a script that
#   sets SCENARIO_AD_START=0.10.0 before sourcing, agent-director 0.10.0's
#   binary (`install_ad_010`), with no release install, no agent-director-admin
#   and no store yet. SCENARIO_AD_START=0.17.0 instead installs the real
#   legacy displayed-state fixture in the fresh HOME, with its own store
#   and the scenario's isolated tmux socket. A shared-mode script that sets
#   SCENARIO_AD_START fails;
# - writes no agent-director config.toml: agent-director's default settings
#   (a scenario that needs others writes them with `write_ad_settings`);
# - once SCENARIO_PORT is picked, writes the MCP config the stub's session
#   reads, $HOME/.claude/slack-mcp.json naming that port (`write_mcp_config`),
#   which is the `mcp_config_path` a persona config defaults to;
# - installs the tmux shim (fixtures/tmux-shim.sh) for the scenario's CSCB
#   processes, in `log` mode, and starts the CSCB process record (see "CSCB
#   processes and the tmux shim").
# Keep HOME, TMUX_TMPDIR and PATH as sourcing set them. Sourcing also sets
# SCENARIO_REAL_TMUX (the real tmux, resolved before PATH changed; the trap
# stops the scenario's tmux server with it), SCENARIO_AD_BIN (the standard
# path, which holds the shim) and SCENARIO_AD_SHIM_LOG (the shim's log; its
# one line format is stated in the shim's header, and nowhere else).
#
# CSCB processes and the tmux shim (fmk mode). A CSCB process is the bot
# server, or a CLI command or driver the scenario runs:
# every `start` run (`run_start`, `start_server`), every `stop` run
# (`stop_server` and the trap's), every bot server they leave, and every
# command run through `cscb_run`. Each starts with the tmux shim's bin
# directory first on its PATH; agent-director inherits that PATH (the client
# passes its caller's whole environment), so every tmux call agent-director
# makes for CSCB reaches the shim. The scenario's own shell keeps the real
# tmux and never has the shim on its PATH: the harness plays the human there,
# so its agent-director calls and their tmux calls are never CSCB's.
# - The shim lives at SCENARIO_TMUX_SHIM_BIN/tmux (SCENARIO_TMUX_SHIM_BIN is
#   `$SCENARIO_ROOT/tmux-shim/bin`), with its real tmux, its mode file
#   (SCENARIO_TMUX_SHIM_MODE_FILE) and its log (SCENARIO_TMUX_SHIM_LOG) in
#   the directory above (SCENARIO_TMUX_SHIM_DIR). Its modes, mode file and
#   line format (the agent-director shim's) are stated in its header.
# - The record (SCENARIO_CSCB_RECORD, `$SCENARIO_ROOT/cscb-processes`) never
#   drops a process. One line per entry, TAB-separated:
#     proc TAB <role> TAB <pid> TAB <starttime> TAB <from> TAB <words>
#     gone TAB <pid> TAB <starttime> TAB <time>
#   <role> is `start`, `stop`, `server` or `run`; <starttime> the process's
#   start time in clock ticks since boot (/proc/<pid>/stat field 22, which
#   no later process given the same PID shares; `-` when unknown); <from>
#   and <time> are in the logs' layout (seconds, six decimals); <words> the
#   command, `printf %q`-quoted. A run records itself, in the subshell that
#   then execs the command (so the PID is the command's own), before the
#   command starts; <from> is then. A bot server is recorded once the harness
#   sees its PID in a state dir's server.pid (after every CSCB run, in
#   `start_server`, before every read of the record and in the trap); <from>
#   is its start time from /proc (never later than the true one). A `gone`
#   entry is added, with the time then, once the harness sees the process
#   ended (after each run, after `stop_server`, before every read and in the
#   trap). A log line's parent is a recorded process only when its PPID is
#   the entry's PID and its time lies in the entry's window, from <from> to
#   the earliest `gone` time (open while it runs), so a PID the system gives
#   to another process later never matches. A bot server that exits before
#   it writes its PID file (a start the server refuses) is not recorded.
# - SCENARIO_SHELL_CMDLINE is the script's own command line (/proc/$$/cmdline),
#   quoted as the shims quote a parent's: the parent field of every call the
#   scenario's shell or a subshell of it makes.
#
# Guards. Every helper below that runs agent-director, installs, moves or
# swaps an agent-director binary or the shim, reads or edits the store with
# sqlite3, or plays a human's tmux step, seeds a session or label, or runs the
# find-missing loop calls `require_ci_image` and then `require_scenario_home`
# as its first two steps, before any copy, move, install, sqlite3 or tmux step.
# The shared_stub_permission helpers are a separate shared-mode fixture route:
# they keep the image HOME, bind reads to the actual persona's AD session, and
# write only scratch-fenced stub controls. They never bypass an fmk HOME guard.
#
# Matchers. Scenario scripts assert a line's class prefix,
# persona ref and distinguishing fragments, never a whole sentence the unit
# tests own. A matcher is one or more fixed-string fragments; a line matches
# when it holds every fragment, in the given order (anything may sit between
# two fragments). A plain string is a one-fragment matcher, so every function
# below that takes a <matcher> also takes a plain fixed string. Build a
# multi-fragment matcher with `matcher`; the `*_match` builders return one.
# Fragments are fixed strings (no regex), matched unanchored: a `cwd=<dir>`
# fragment also matches a longer directory, so give no working dir a name
# that is a prefix of another's.
#
# Functions (every step that can fail calls `fail`, which prints the runner's
# `FAIL: <test>: <step>` line and exits 1; the trap then cleans up):
#
#   Composed shared-channel scenarios (both modes; permission fixture exception above)
#   configuration_request <id> <request|revise|refresh|cancel> [name/channel/delivery...]
#       publish production-built request in scratch state; wait at most 30 s for its
#       current durable review, or for cancel's exact retained request to be recorded
#       with requested intent and active review cleared. Missing/stale evidence fails.
#   scenario_id <C|G|D|U|B|T|A|F> <name> deterministic Slack ID from TEST_NAME and name
#   scenario_ts                          fresh increasing Slack ts, retained counter under run tag
#   scenario_text <name>                 plain message text tagged with TEST_NAME
#   scenario_mention_text <user> [text]   Slack mention markup owned by this helper
#   scenario_broadcast_text <here|channel> [text]
#   slack_message_event <channel> <text> <ts> [user] [channel-type]
#   slack_mention_event <channel> <text> <ts> [user]
#   slack_reply_event <channel> <root> <text> <ts> [user] [parent-user]
#                                       print Slack events, for seeding or paired pushes
#   slack_push_message <label> <channel> <text> <ts> [user] [type] [flag]
#   slack_push_mention <label> <channel> <text> <ts> [user] [flag]
#                                       one app_mention; use slack_push_message at the same ts
#                                       for the second message event of a mention
#   slack_push_broadcast <label> <channel> <here|channel> <text> <ts> [flag]
#   slack_push_reply <label> <channel> <root> <text> <ts> [user] [parent-user] [flag]
#   slack_push_own_reply <label> <channel> <root> <text> <ts> [flag]
#                                       reply whose parent user is this label's configured bot
#   slack_push_other_bot <label> <channel> <text> <ts> [flag]
#   slack_push_edit <label> <channel> <original-ts> <text> <edit-ts> [flag]
#   slack_push_delete <label> <channel> <deleted-ts> <event-ts> [flag]
#   slack_push_reaction <label> <channel> <message-ts> <reaction> <event-ts>
#   slack_push_dm <label> <channel> <text> <ts>
#   slack_push_group_dm <label> <channel> <text> <ts>
#   slack_push_member_joined <label> <channel> <event-ts> [self|other|user-id]
#   slack_push_channel_left <label> <channel> <event-ts> [self|other|user-id]
#                                       all push helpers print the envelope ID; HTTP bounded by
#                                       SCENARIO_SLACK_PUSH_S, any refusal fails
#   slack_membership_event <member_joined_channel|channel_left> <label> <channel>
#       <event-ts> [self|other|user-id]   pure event, usable by slack_stub_push_installation
#   scenario_attachment <name>          JSON fixture: Slack file + independent queue/tag expectations
#   scenario_stub_name <user|channel> <id> default stub lookup name (channel D… is dm);
#       only for unmodified, successful default name lookups, not custom overrides/fallbacks
#   slack_attachment_event <message|mention|reply> <channel> <root-or-dash> <text>
#       <ts> <user> <attachment-json>    pure event; mention text comes from scenario_mention_text
#   slack_push_attachment <label> <same event args...>   returns envelope ID
#   slack_recorded_button <label> <channel> <message-ts> <action-id-or-prefix>
#       prints the one matching button of the last successful recorded post/update;
#       missing/ambiguous evidence fails; preserves action ID, value and block ID
#   slack_push_button <same button args...> <human-user> returns interactive envelope ID
#   shared_stub_permission_setup <work> BEFORE launch: select existing displayed-states stub,
#       fence/export scratch TMPDIR. Stub must already be copied into SCENARIO_STUB_DIR.
#   shared_stub_permission <permission-1|permission-2|receipt|outcome|complete-1|complete-2> <work> <key> [token]
#       uses actual AD session; each permission once/session. receipt releases ONE submitted
#       text because displayed-states delays receipts. outcome reads a previously returned
#       request token's decision/delivery. complete-N <token>, once AD reads that request
#       allow/delivered, ends its turn through the registered Stop hook and waits for AD
#       itself to read waiting; once/session, no retry. 30 s total / 5 s per AD call; no
#       pane inspection.
#       Setup and controls preserve HOME; all control files stay under SCENARIO_ROOT.
#   shared_stub_notice_setup <work> BEFORE launch: select ordinary at-once receipts and
#       scratch TMPDIR; unnecessary if shared_stub_permission_setup selected that work.
#   shared_stub_notice <end|ended|resume> <work> <key> <evidence-file>
#       applied session_restart_delay MUST be 0; exact configured work/key and actual AD
#       session must bind to our scratch stub. end requires waiting, no open/unproven
#       permission and a fresh evidence path; submits the fixture sentinel ONCE through
#       AD and proves ended. ended rechecks it before/after queuing real work. resume
#       requires that exact completed end evidence, calls AD resume ONCE and proves
#       waiting in the same conversation (30 s total, 5 s/call, 20 s observation).
#       Resume selects ordinary receipts: do displayed-state permission phases first;
#       their retained controls are never replayed. Errors/uncertain submissions fail
#       without retry. No queue/state edits. Caller drains prior work before end,
#       admits no concurrent workload, then snapshots and proves queued work's receipts
#       after resume via shared_wait_queue_drained. AD waiting alone is not delivery.
#   slack_post_mark                     last complete stub record seq (capture before trigger)
#   slack_successful_post <label> <channel> <after-seq> <expected-fragment>...
#   slack_wait_successful_post <same args...>
#       exactly one successful top-level post; ordered nonempty literal fragments.
#       JSON {seq,label,channel,ts}, independent of Thread Memory. Missing match exits 75;
#       missing/invalid/ambiguous evidence fails. Wait retries ONLY 75 to RECORD_WAIT_S.
#   slack_wait_messages_waiting <label> <channel> <after-seq> <name> <key> <count>
#       same wait, matching the full production restarts-off notice except its valid
#       elapsed age. Actual persona label and destination are independent expectations.
#       Readers cap each regular file at 64 MiB; incomplete final records are deferred.
#   slack_push_observed_post <recipient-label> <sender-label> <channel> <post-seq> [flag]
#       echo that exact successful post's actual text/ts through Socket Mode, with sender
#       IDs from its configured installation. Returns the envelope ID; caller checks ACK.
#       The stub does not automatically broadcast its API posts. This echo proves intake,
#       while the independent API record proves the post; it creates no post/join fact.
#   shared_queue_snapshot <output> <key> [prior-snapshot...]
#       validated union of actual journal observations, atomically to a fenced scratch file;
#       retain before compaction; never reconstruct discarded content from a key marker
#   shared_queue_receipts <key> <original-snapshot> [prior-snapshot...]
#       JSON completion/progress over current journal plus archives, exact own-session
#       transcript receipts via production parser/matcher. Original snapshot fixes progress;
#       pass it also as a prior snapshot after compaction. New items/reminders cannot renew
#       progress. Completion covers ALL accepted items/parts, including reminders.
#   shared_wait_queue_drained <same args...> uses DELIVERY_IDLE_WAIT_S and DELIVERY_MAX_WAIT_S;
#       only increasing original receipted parts renew idle bound. Failure detail is numeric,
#       at most eight incomplete items; unreadable evidence cannot pass or renew progress.
#   shared_thread_joins <key> [channel stamp-json] production-parsed saved joins as JSONL
#   shared_own_post_records <key> production-parsed post-intent/outcome JSONL for discovery;
#       header/digest key omitted. Discovery does not establish freshness or unresolved state.
#   shared_own_post_state <key> <operation-id> <channel> <stamp-json> <unresolved|joined|none>
#   shared_wait_own_post_state <same args...>
#       exact durable intent/outcome JSON {intent,outcome}; retain the operation and expected
#       stamp from independent scenario evidence (e.g. that reply's accepted Post Hold).
#       unresolved requires a complete intent with NO outcome. Pending intent/outcome or
#       incomplete tail returns 75; malformed/missing/unreadable evidence, wrong channel/stamp
#       and a contrary outcome fail. Reads cap regular files at 64 MiB in scratch state and
#       SCENARIO_SLACK_PUSH_S per call; wait retries only 75 to RECORD_WAIT_S (fallback push
#       bound), each read capped by the remaining wait. Never loads/repairs a store. Observe
#       before kill, retain output before compaction; no inference from API records/file existence.
#       Caller controls concurrent resolution and checks current authority/membership separately.
#   Membership timing: use text MEMBERSHIP_REQUEST_TIMEOUT_MS / MEMBERSHIP_ATTEMPT_TIMEOUT_MS /
#       MEMBERSHIP_RETRY_MIN_MS / MEMBERSHIP_RETRY_MAX_MS, and text membershipRetryDelay
#       <failures> [retry-after-seconds]. These print the production membership exports.
#   shared_queue_joins_saved <key> <snapshot>... requires a saved join for EVERY queue join
#   shared_dedupe_preserved <key> <before-snapshot> exact dedupe facts, no full accepted content
#   shared_persona_facts <key> [channel] saved assignments/stamps/leaves/incarnation/marker;
#       historicalMembership is disk history, never live eligibility
#   shared_delivery_expectation <key> <name> <slack|cron|interject> <channel-or-sender>
#       <ts> <sender-id> <via-or-dash>    one independent JSONL expected acceptance
#   shared_assert_accounting <expectations-jsonl> <server-log> (<key> <snapshot>)...
#       exact accepted set AND received diagnostic multiset across rotations; one cumulative
#       snapshot per persona, including pre-compaction history; source/sender/via all checked
#   shared_expected_parts <text> <ts> <user-id> <user-name> <channel> <channel-name> <via>
#       <root-or-dash> <attachment-json-or-dash> production tag-builder JSON parts, independent
#       of actual accepted/fixed records (explicit resolved names, no online lookup)
#   shared_injected_expected_parts <text> <retained-ts> <sender>
#       Production-built injected tag parts, independent of fixed output (JSON).
#   shared_assert_injected_content <key> <server-log> <snapshot> <cron|interject>
#       <sender> <retained-ts> <text> <expected-parts-json>: exact original plus all
#       own-session receipts; wrong source/sender/time, reminders or missing evidence fail.
#       Snapshot/logs stay under SCENARIO_ROOT. Transcripts use the separate shared HOME:
#       only direct .claude/projects/<project>/<session>.jsonl files bound by the existing
#       receipt adapter to this persona's attempts/logs; symlink traversal is refused.
#   shared_cron_identity <crontable-file> <prompt-path-as-written>
#       Production parser's identity; exactly one matching schedule and no errors required.
#   configuration_recovery_request <id> <damaged-file> <new-retained-request> [replacement-file]
#       Publish a production-validated restore (no replacement) or replace request through
#       config.json.request.tmp -> .request. Retain exact JSON outside live state, refusing
#       an existing artifact. No wait: caller owns refused start/live review and confirmation.
#   shared_recovery_pending <retained-request> <preview-file>
#   shared_recovery_consumed <retained-request> <reviewed-preview-file>
#       One-shot durable exact request/preview or consumed activation evidence, JSON metadata.
#       Caller retains the preview before confirmation; missing/stale evidence fails.
#       All six helpers are image guarded, preserve HOME and use SCENARIO_SLACK_PUSH_S
#       as a positive process bound (no polling). File arguments are scratch fenced;
#       recovery/cron reads cap at 64 MiB and never load, repair or mutate an authority.
#       _scenario_shared_read <entry> <args...> is their bounded, allowlisted printer dispatch.
#   shared_assert_content <key> <server-log> <snapshot> <channel> <ts> <original-text>
#       <expected-parts-json> <attachment-json-or-dash> requires original queue text/file,
#       exact independent fixed parts AND transcript receipts; prints metadata only
#   Evidence bounds in fmk-texts.ts: sharedEvidenceBytes, sharedScratchBytes and the injected
#       transcript reader cap regular files at 64 MiB; missing/nonregular/oversized files fail.
#       sharedQueueRecords accepts 1-32 journals, sharedLogPaths at most 32 log rotations,
#       and sharedReceiptView at most 256 transcript paths. Their JSONL readers defer partial
#       tails and reject damaged complete records; a partial receipt cannot prove delivery.
#       These limits do not apply to every reader: shared_queue_items/acceptedQueueItems
#       reads the whole journal with readFileSync and no byte cap; ENOENT returns no items,
#       other read errors or damaged complete records fail. _scenario_complete_jsonl (stub/
#       session records) streams without a byte cap, returns no rows for an absent file and
#       rejects malformed complete rows. Both defer partial tails; callers decide whether
#       an empty result meets their assertion (ACK assertions require positive evidence).
#   slack_stub_control_seed <file> (<label> <fake-suffix>)...
#                                       atomically write initial controls with tagged bot/app/user IDs,
#                                       one common team and empty memberships, before starting the stub
#   slack_stub_controls <control-file>  initialize private control snapshot from scratch file;
#                                       subsequent wrappers POST it, never rewrite the watched file
#   slack_stub_identity <label> <user_id|bot_id|team_id|app_id>
#                                       read explicit identity from control; absent/ambiguous fails
#   slack_stub_redeliver <label> <envelope-id> [attempt] [reason]
#   slack_stub_push_installation <label> <event-json> <foreign-label>
#                                       retry preserves event identity; foreign installation uses
#                                       that label's configured identity; print new envelope ID
#   slack_stub_close_socket <label> [refuse-count]
#   slack_stub_inventory_page <label> <cursor> <next-cursor> [channel/flags...]
#                                       flags: public|private, local|external, member|nonmember|omit;
#                                       e.g. C…/private/local/omit; no channels is an empty page
#   slack_stub_inventory_pages <label> <cursor> <next-cursor> <page-size> [channel/flags...]
#                                       the same channels as chained raw pages of at most <page-size>:
#                                       the first at <cursor>, the last naming <next-cursor>; pass the
#                                       production MEMBERSHIP_PAGE_LIMIT (fmk-texts) to page as Slack does
#   slack_stub_inventory_clear <label>  remove all custom pages (then add desired pages)
#   slack_stub_fault <label> <method> <outcome> [key=value...]
#                                       keys cursor/channel/user/thread_ts/error (strings), after/times/
#                                       retry_after/delay_ms (integers), performed (boolean),
#                                       body (JSON from slack_stub_inventory_body or event builder)
#   slack_stub_inventory_fault <label> <cursor> <outcome> [key=value...]
#   slack_stub_post_lost <label> <channel> <true|false> [key=value...]
#   slack_stub_post_fail <label> <channel> <error|rate_limit> [key=value...]
#   slack_stub_history_fault <label> <history|replies> <outcome> [key=value...]
#   slack_stub_faults_clear <label>
#   slack_stub_history <page-size>       enable history/replies, preserve existing seeds/posts
#   slack_stub_history_seed <channel> <event-json>
#   slack_stub_inventory_body <next-cursor> [channel/flags...]
#                                       print raw page for a delayed conflicting inventory answer
#                                       Controls use SCENARIO_SLACK_PUSH_S; HTTP rejection fails.
#                                       Every replacement resets fault counters, drops prior one-shot
#                                       closes/pushes, and preserves other settings. Initialize once;
#                                       do not concurrently edit the original control or snapshot.
#   slack_stub_records <event> [field=value...]
#   slack_stub_record_count <event> [field=value...]
#   slack_stub_record_field <field> <event> [field=value...]
#                                       complete matching JSONL records/count/last field; malformed
#                                       complete records fail, partial trailing line is ignored
#   slack_stub_control_fired <event> [field=value...]
#                                       require and print matching fault/redelivery/close evidence
#   slack_ack_count <envelope-id>        exact count, requires a recorded push (missing != zero)
#   slack_wait_one_ack <envelope-id> [seconds]
#                                       poll up to RECORD_WAIT_S (else push bound), fail on >1 or 0
#   slack_expect_no_ack <envelope-id> <seconds>
#                                       observe the whole bound, fail on any acknowledgement
#   slack_envelope_times <envelope-id>   push/ack monotonic times and connection IDs, no verdict
#   scenario_attempt_id <name>          retained TEST_NAME-scoped logical attempt ID
#   attempt_args <id> <channel> <delivery> [assignment|retry]
#   stub_session_submit <dir> <tool> <args> [keep|lose]
#                                       append once and return request ID immediately
#   stub_session_group <dir> (<tool> <args> <keep|lose>)...
#                                       append whole group in ONE write; return each request ID
#   stub_session_result <dir> <id> [seconds]
#                                       wait at most SCENARIO_STUB_CALL_S; print result, error or lost
#   stub_session_call_lost <dir> <tool> <args>
#                                       submit then wait; fail unless status is lost (no apply claim)
#   stub_session_sessions <dir>          complete session/request observation JSONL, no wait
#   scenario_attempt_call <dir> <args> [keep|lose]
#   scenario_attempt_group <dir> <args>...
#                                       actual set_channel_delivery calls; grouped calls return IDs
#   expect_attempt <step> <dir> <args> <key> <effective|unavailable-reason> [new|history] [isError]
#                                       compare result with installed production builder/durable outcome
#   shared_channel_saved <key> <channel>
#   shared_channel_effective <key> <channel> <eligible|membership-reason>
#                                       effective uses caller's independently observed LIVE membership;
#                                       persisted membership alone never proves current eligibility
#   shared_thread_since <key> <channel>
#   shared_thread_created <key>          read production-validated authority; missing persona fails
#   shared_thread_file <key>             print true/false; reject symlink/non-regular journal
#   shared_attempt_applications <key> [channel]
#   shared_attempt_order <key> [channel] count/ordered JSONL applied outcomes, including retired lives
#   shared_queue_items <key>             production-validated accepted records in seq order, with via
#                                       and hold metadata (a held record does not prove release);
#                                       current journal only, no reconstruction of compacted history
#   shared_queued_count <key> <channel> <ts> [via]
#                                       state readers are immediate, scratch-fenced and read-only
#                                       Disk records do not certify runtime durabilityPending repair
#                                       or hold release; scenarios prove those through router evidence.
#
#   Steps and cleanup
#   fail <step>                        print the FAIL line and exit 1
#   on_exit <function>                 run <function> in the EXIT trap (see "Exit hooks")
#   track_pid <pid>                    kill <pid> in the EXIT trap (a background stub, for example)
#   stop_tracked_pid <pid> [<timeout-s>] [<step>]
#                                      SIGTERM <pid>, fail unless it is gone within <timeout-s>
#                                      (default 10), then stop tracking it
#
#   State dirs, ports, files
#   new_state_dir [<label>]            fresh state dir under SCENARIO_ROOT, exported as SLACK_STATE_DIR
#   reset_state_dir <archive-label>    stopped same-server life: archive state, recreate its canonical path
#   free_port                          print a free loopback port (20000-29999)
#   make_workdir <name>                create and `git init` SCENARIO_ROOT/work/<name>; print its path
#   write_config                       stdin -> $SLACK_STATE_DIR/config.json, written atomically
#   write_file <path> [<mode>]         stdin -> <path>, written atomically (mode applied before the rename)
#
#   Server
#   run_start [--live]                 run `start`; set START_RC and START_OUT; never fails
#   start_server [--live]              run `start`, fail unless it exits 0 and the daemon is running; set SERVER_PID
#   stop_server [--stop-bots]          run `stop` (bounded at 90 s; 124 when it is not done by then) for
#                                      $SLACK_STATE_DIR (output in STOP_OUT); fail unless its daemon is
#                                      gone, then forget its PID
#   server_pid                         print the PID in $SLACK_STATE_DIR/server.pid (empty when none)
#   pid_alive <pid>                    true when <pid> is a live process (a zombie counts as gone)
#   port_listening <port>              true when an HTTP server answers on 127.0.0.1:<port>
#   port_closed <port>                 true when nothing answers on 127.0.0.1:<port>
#
#   Matching and counting (server.log is $SLACK_STATE_DIR/server.log)
#   matcher <fragment>...              print a matcher of the fragments, in order
#   matcher_text <matcher>             print a matcher readably (fragments joined by " … ")
#   count_in <file> <matcher>          print how many lines of <file> match (0 when no file)
#   count_log <matcher>                print how many server.log lines match (0 when no log)
#   first_log_line <matcher>           print the line number of the first matching server.log line (empty when none)
#   last_log_line <matcher>            print the line number of the last matching server.log line (empty when none)
#   expect_count <matcher> <want> <step>
#                                      fail unless exactly <want> server.log lines match
#   wait_for_log <matcher> <timeout-s> [<step>]
#   wait_for_count <matcher> <min> <timeout-s> [<step>]
#   overrides_stem <line>              print the text of <line> (the printer's TEST TIMER OVERRIDES
# ACTIVE line) up to its colon, the match for that line
#                                      of any override set; exit 1 (after failing) unless it starts
#                                      with `[slack] `. Call it as `X="$(overrides_stem ...)" || exit 1`
#   expect_one_overrides_line <step> <count-before> <wait-s>
#                                      since <count-before> (`count_log` of OVERRIDES_STEM taken
#                                      before the start), wait up to <wait-s> for, then require,
#                                      exactly one server.log line matching OVERRIDES_STEM, ending
#                                      with OVERRIDES_LINE (both set by the calling script from the
#                                      printer): the server read the test_timer_overrides block
#   wait_for_file <path> <timeout-s> [<step>]
#   wait_until <timeout-s> <step> <command> [<arg>...]
#   session_barrier_mark [--position] <name>...
#                                      before a server (re)start, record each persona's Session
#                                      connected count; with --position (inside one server),
#                                      record server.log's line count instead
#   session_barrier_wait <timeout-s> <step>
#                                      under one timeout, wait until every marked persona's count
#                                      has risen or, with --position, its last Session connected
#                                      line is after the mark and its last MCP session dropped
#                                      line; fail naming the personas still waiting
#
#   Line builders (each prints a matcher; see "Line builders" for the fragments)
#   persona_ref <name>                 print `"<name>" (key=<key>)` (text, not a matcher)
#   persona_start_match <index> <name>
#   session_connected_match <name>
#   skip_match <name> [<cwd>]
#   completion_match <persona-count>
#   counts [<field>=<n>]...            print the reload counts field (text, not a matcher)
#   preview_header_match [<field>=<n>]...
#   applied_match [<field>=<n>]...
#   destructive_match <name> <setting>
#   expect_completion <persona-count> <step> <part>...
#                                      fail unless the last completion line holds every "<n> <what>" part
#
#   Reload files ($SLACK_STATE_DIR/config.json.pending, .last-applied)
#   PENDING_HEADER                     line 1 of every pending file (src/reload-fingerprint.ts PENDING_FILE_HEADER)
#   pending_has_line <matcher>         true when a line of the pending file matches
#   check_pending_layout <step> [<field>=<n>]...
#                                      fail unless the pending file has the header, a sha256
#                                      fingerprint line and (with counts) a line holding `counts <field>=<n>...`
#   hold_not_applied <hold-s> <step> [<command> [<arg>...]]
#                                      for <hold-s> seconds: the record keeps its inode and bytes, no new
#                                      `[slack] reload-applied:` line, <command> stays true; then the
#                                      pending file still exists
#
#   HTTP
#   interject_status <persona> [<port>] [<body-file>]
#                                      print the HTTP status of POST /interject (000 when nothing
#                                      answers); the response body goes to <body-file> when given
#   expect_interject <persona> <status> <step> [<body-fragment>] [<port>]
#                                      fail unless POST /interject answers <status> and (when given)
#                                      its body holds <body-fragment>
#
#   Personas and tokens
#   persona_key <name>                 print the persona key the server derives from an ASCII <name>
#   fake_token <bot|app> <label>       print a fake token, built at runtime
#   count_token_like <file>...         print the number of token-like matches (never the text)
#
#   Guards (each fails with its reason, the FAIL line naming <step>)
#   require_ci_image <step>            fail unless the image marker /etc/cscb-ci-image exists
#   require_scenario_home <step>       fail unless SCENARIO_ROOT is a directory and HOME is under it,
#                                      both as written and by real path
#
#   agent-director install (fmk mode; standard path = $HOME/.config/agent-director/bin/agent-director,
#   admin path = $HOME/.config/agent-director/admin/agent-director-admin, the real binary beside
#   either = <path>.real; each runs both guards first, and each that changes the install
#   checks the shim after its change, apart from `hide_ad_install`, which leaves no file at
#   the standard path to check)
#   install_ad_shim [<step>]           put the binary installed at the standard path behind the shim:
#                                      it is copied to <standard path>.real, then the shim is renamed
#                                      over the standard path. Accepts a regular binary or a link
#                                      resolving to the same executable name in the scenario's
#                                      versions/<64 lowercase hex>/ store; never changes its target,
#                                      current or layout metadata. Missing, dangling, out-of-layout
#                                      and shim links fail, as does an entry already holding the shim
#   install_ad_admin_shim [<step>]     the same for the agent-director-admin installed at the admin
#                                      path
#   reshim_ad [<step>]                 the re-shim after any install.sh run (the harness's or a
#                                      runbook's own install command): `install_ad_shim`, then
#                                      `install_ad_admin_shim` when a file or link is at the admin path
#   install_ad_release [<step>]        run the release's install.sh in the scenario HOME
#                                      (`--binary <release binary> --admin-binary <release
#                                      agent-director-admin> --no-symlink --no-hooks`, stdin from
#                                      /dev/null, cwd HOME; output in AD_INSTALL_OUT), then `reshim_ad`
#                                      and `check_ad_admin_shim`; a failed run fails the step with
#                                      install.sh's output. A release of 0.18.0 or later also gets
#                                      `--journal-maintenance-window --journal-roots-complete
#                                      --journal-backup <new dir under SCENARIO_ROOT>` (needed to
#                                      cross a store below schema v16, ignored otherwise; 0.17.x
#                                      refuses them). The caller keeps every agent-director process
#                                      stopped across a crossing install, which refuses otherwise
#   ad_release_at_least <X.Y.Z> [<record>]
#                                      true when the release record's version (default: the last
#                                      installed, SCENARIO_INSTALLED_AD_RECORD) is X.Y.Z or later;
#                                      false when no release is installed yet
#   install_ad_legacy_displayed [<step>] install the real 0.17.0 fixture into a fresh AD directory;
#                                      selects verified binary/admin/installer without changing the default
#   check_ad_runtime <binary> <record> [<step>] verify version, commit and digest; returns 1 only for
#                                      identity mismatch (setup errors fail); retains passing observations
#                                      in SCENARIO_ROOT/ad-runtime.jsonl. SCENARIO_INSTALLED_AD_RECORD
#                                      names the record selected by the last successful release install.
#   install_ad_010 [<step>]            copy agent-director 0.10.0's binary to the standard path, then
#                                      `install_ad_shim` (no install.sh run, no store made)
#   swap_ad_binary <release|0.10.0|<abs-path>> [<step>]
#                                      replace only the binary behind the shim at the standard path
#                                      (the release's, 0.10.0's, or a stand-in or wrapper file);
#                                      agent-director-admin stays as installed
#   hide_ad_install [<step>]           scenario 8's not-found step: move the shim and the binary
#                                      aside together (to $SCENARIO_ROOT/ad-aside), leaving no file
#                                      at the standard path; when the binary cannot move, the shim
#                                      goes back before the step fails
#   restore_ad_install [<step>]        move both back, the binary first, then `check_ad_shim`; when
#                                      the shim cannot move, the binary goes aside again before the
#                                      step fails
#   install_ad_stand_in <version|unparseable> <reject|pass> [<step>]
#                                      harness addition (scenarios 8 and 23, test-20): put
#                                      fixtures/ad-version-stand-in.sh behind the shim, through
#                                      `swap_ad_binary`, after writing its settings beside it
#                                      (<path>.real.settings): `version` reports <version> (or, for
#                                      `unparseable`, a line no client parses), `reject` turns every
#                                      reuse flag into a flag the release does not define, and every
#                                      call goes to the image's release binary (SCENARIO_RELEASE_BIN);
#                                      then the shim check and a check that the stand-in is behind it.
#                                      The fixture's header states the settings format
#   restore_ad_install_with_stand_in <version|unparseable> <reject|pass> [<step>]
#                                      harness addition (scenario 8, test-20): after
#                                      `hide_ad_install`, put the shim back with the stand-in, set as
#                                      `install_ad_stand_in` sets it, behind it in place of the hidden
#                                      binary: settings, then the stand-in at <path>.real, then the
#                                      shim; the hidden binary is removed. When the shim cannot move,
#                                      the stand-in is removed again (the install stays hidden) before
#                                      the step fails; then both checks
#   check_ad_shim [<step>]             fail unless the standard path holds a regular file, not a
#                                      symlink, executable and carrying the shim's marker, with an
#                                      executable regular binary copy beside it that is not the shim
#   check_ad_admin_shim [<step>]       the same check at the admin path
#
#   Harness agent-director calls (fmk mode; both guards first; run the standard path, the shim)
#   ad <arg>...                        run agent-director with <arg>...; status and output pass
#                                      through. As a plain command (not in `$( … )` or a pipeline)
#                                      its parent is the scenario's own shell ($$), as the shim logs
#   ad_capture <arg>...                the same, as a direct child of the shell; set AD_RC, AD_OUT
#                                      (stdout file) and AD_ERR (stderr file); never fails on the
#                                      call's status. One attempt by default, including dynamic argv.
#   ad_capture_retry [--deadline-ms <monotonic-ms> --] <arg>...
#                                      opt-in get/get-many/list/status ErrStoreBusy retry, at most five
#                                      attempts, retaining each reply and final AD_STARTED_US/AD_FINISHED_US.
#                                      Timed callers supply the deadline and reject late replies themselves.
#                                      An expired deadline before the first call returns 1 with AD_RC=124,
#                                      empty capture paths/timestamps and no AD call. Not for exact-call counts.
#   with_ad_read_retry <function> [<arg>...]
#                                      invoke a shell predicate once with bounded AD read retries inside;
#                                      no retry of a successful wrong-state answer or of the assertion itself
#   ad_admin <arg>...                  `ad` for agent-director-admin at the admin path (its shim):
#   ad_admin_capture <arg>...          and `ad_capture` for it. agent-director-admin is the
#                                      operator tool that holds `kill-finished` and `delete`; a
#                                      scenario makes those only through `ad_kill_include_finished`
#                                      and `ad_delete_unusable_row`
#
#   The scenario store ($HOME/.config/agent-director/state.db; both guards first; no other store)
#   ad_store_edit <statement>          run exactly one sqlite3 statement (no `;` but one at its end);
#                                      print its output; fail with sqlite3's error
#   ad_store_id                        open the store read-only and print its store id (store_meta
#                                      key store_id); fail, saying why, unless it is 16 lowercase hex
#                                      characters (a 0.10.0 store has none)
#   ad_store_row <instance-id>         open the store read-only and print the row of <instance-id> as a
#                                      one-element JSON array (sqlite3 -json); fail when the id holds a
#                                      character other than letters, digits and `._:@-`, or no row has it
#   ad_store_peek <instance-id>        open the store read-only and print the row as one object in
#                                      `get`'s shape (labels an object, launch_started_at ISO, NULL
#                                      columns left out); nothing when no row has it. From 0.18.0 a
#                                      harness get, status or list checks the rows it reads and may
#                                      mark or note them, so a passive observation reads this instead
#   ad_store_no_agent_pane <step> <id> repoint pane_id at a nonexistent pane, advancing row_version
#                                      and keeping the worker alive (0.18.0 pane-not-found fixture)
#   ad_store_backup <dest>             the switch-over runbook's online-consistent copy of the store
#                                      (step 8): sqlite3's `.backup`, the store opened read-only, into
#                                      <dest>, a new file under SCENARIO_ROOT (as written and by the real
#                                      path of its directory) whose path holds no `'` or control
#                                      character; then the copy's `PRAGMA integrity_check` must read
#                                      `ok`, or it fails
#   ad_store_pending_no_launch <instance-id>
# `pending` row with no launch start, made from
#                                      the row (the persona's live row) with one `ad_store_edit`
#                                      UPDATE: state `pending`; launch_started_at, launch_token, pid,
#                                      proc_starttime, pane_id, pane_pid and pane_starttime NULL;
#                                      row_version advanced by one; every other column kept. Fails
#                                      when the id holds a character other than letters, digits and
#                                      `._:@-`, or no row has <instance-id>. The UPDATE is guarded by
#                                      the row_version read before it (`AND row_version = <rv>`): it
#                                      fails when it changed no row (agent-director wrote the row in
#                                      between), and when the row read after it differs from the
#                                      one before in any column but those named here, or not as
#                                      named. Then, before 0.18.0, a harness `status` read
#                                      (`ad_capture`) must read `pending` with no launch_started_at, or
#                                      it fails. From 0.18.0 there is no such read: that row is past
#                                      its grace, so the next read of it marks it missing
#
#   agent-director's settings file (fmk mode; harness addition, scenarios 10, 20 and 24
#   (test-22, test-23, test-26); the image guard, then the HOME check, before any write)
#   write_ad_settings [--pause <value>] [--state <key>=<seconds>] [<key>=<value>...]
#                                      --state selects needs_intelligence_timeout_seconds or
#                                      idle_screen_timeout_seconds, positive integer seconds in AD's range;
#                                      these go in [state], independently of the existing [tmux] pairs.
#                                      replace the scenario HOME's agent-director settings file
#                                      (HOME joined with the package's AD_SETTINGS_RELATIVE_PATH,
#                                      read through fixtures/fmk-texts.ts, as are the table names and
#                                      the pause key) whole, by one rename (`write_file`), so no
#                                      reader sees half a file: a `[tmux]` table holding each
#                                      `<key> = <value>` in the order given, when any is given, then a
#                                      `[pause]` table holding `timeout_seconds = <value>` with
#                                      --pause. Each <value> is written as the TOML value text given
#                                      (`120`, `29` below a minimum, `"120"` a string), so a refused
#                                      value can be written on purpose. No table (no argument)
#                                      removes the file: agent-director's defaults. Fails for a
#                                      <key> that is not a TOML bare key of lowercase letters, digits
#                                      and `_`, a key given twice, an empty <value> or one holding a
#                                      control character, and refuses a settings directory that
#                                      resolves outside SCENARIO_ROOT (checked, when the directory
#                                      exists, before the file is removed or the directory created,
#                                      and again once it is created) or a settings path that is not a
#                                      regular file. Reads the file back and fails unless it holds
#                                      exactly what was written; sets AD_SETTINGS_FILE to its path.
#                                      `_scenario_ad_tmux_setting`, the stub's re-fire and
#                                      `ad_store_mark_finished` read the `[tmux]` values it writes.
#                                      Examples:
#                                        write_ad_settings pending_grace_seconds=120 stopping_window_seconds=30
#                                        write_ad_settings --pause 45 pending_grace_seconds=120
#                                        write_ad_settings starting_session_seconds='"120"'
#                                        write_ad_settings          (removes the file)
#
#   Stub workers (fmk mode; fixtures/stub-claude.sh's header states the modes, the
#   SessionStart re-fire, its stop line and the MCP session; each runs both guards first)
#   STUB_MODE_AT_ONCE STUB_MODE_SILENT STUB_MODE_MANUAL_START
#                                      automatic SessionStart, silent pending, or harness-Enter pending
#   stub_mode <dir> <mode>            select a mode for the next launch by resolved cwd; the last
#                                      atomic per-directory selection wins. Refuses unknown modes
#                                      and directories outside SCENARIO_ROOT, including symlinks.
#   stub_report_delay <dir> <seconds> postpone automatic SessionStart after the next launch;
#                                      a whole number of seconds (0 for none), stored atomically
#                                      in stub-claude-report-delays. Last selection wins.
#   stub_press_enter <target>         a human answering a stub held at a startup dialog: send Enter
#                                      into the tmux pane <target> (a pane id such as %3, or
#                                      session[:window[.pane]], the session name matched exactly, never
#                                      as a prefix of another session's) on the scenario's own tmux server, with
#                                      the real tmux, from the scenario's own shell (never a CSCB
#                                      process); fails, with tmux's message, when tmux refuses (no
#                                      such pane, say), and refuses when TMUX_TMPDIR is not the
#                                      scenario's or TMUX is set; it does not read the pane to check
#                                      the effect
#   STUB_MODE_LINGER_ON_EXIT           harness addition (scenario 24, test-26, and scenario 13):
#                                      the mode `linger-on-exit`, selected with `stub_mode` like the
#                                      others: the stub reports in at once and, on the `/exit` line
#                                      agent-director's `pause` types, fires SessionEnd (the row reads
#                                      `ended`) and keeps running, its session with it, until
#                                      `stub_release`
#   stub_release <target> [<timeout-s>]
#                                      harness addition (scenario 24, test-26, and scenario 13):
#                                      release the lingering stub in the tmux pane <target> (named as
#                                      for `stub_press_enter`, on the scenario's own tmux server, read
#                                      with the real tmux from the scenario's own shell): SIGUSR1 to
#                                      the pane's process, then fail unless it is gone within
#                                      <timeout-s> (default SCENARIO_STUB_RELEASE_S, 10). Refuses when
#                                      TMUX_TMPDIR is not the scenario's or TMUX is set, and, before
#                                      any signal, unless that process is a stub lingering in
#                                      `linger-on-exit` (its marker `$SCENARIO_BIN/stub-claude-lingering.<pid>`)
#   STUB_MODE_EXIT_ON_PAUSE            harness addition (test-21): the mode `exit-on-pause`, selected
#                                      with `stub_mode` like the others: the stub reports in at once
#                                      and, on the `/exit` line agent-director's `pause` types, ends
#                                      as Claude Code does: fires SessionEnd (the row reads `ended`),
#                                      closes its MCP session and exits 0
#   STUB_MODE_TRANSCRIPT_ON_FIRST_MESSAGE
#                                      (a harness addition) the mode
#                                      `transcript-on-first-message`, a known mode of `stub_mode`:
#                                      `at-once`, except that reporting in writes no transcript
#                                      (SessionStart finds none) and the first message after it does
#   STUB_EXIT_SENTINEL                 (a harness addition) the stub's
#                                      exit sentinel line, `__CSCB_TEST_EXIT__`: typed into a stub's
#                                      pane (`stub_type_line`) it fires SessionEnd and exits
#   stub_type_line <target> <line>     (a harness addition) a human
#                                      typing <line> into the tmux pane <target> (as for
#                                      `stub_press_enter`), then Enter: two send-keys of the real
#                                      tmux on the scenario's own tmux server, from the scenario's own
#                                      shell (never a CSCB process), the line as literal keys (-l);
#                                      fails, with tmux's message, when tmux refuses, refuses when
#                                      TMUX_TMPDIR is not the scenario's or TMUX is set, and refuses an
#                                      empty or blank line (Enter alone is `stub_press_enter`) or one
#                                      holding a control character; it does not read the pane
#   stub_type_exit <target>            a human ending a stub worker: type the stub's sentinel line
#                                      (STUB_EXIT_SENTINEL, `__CSCB_TEST_EXIT__`) and Enter into the
#                                      tmux pane <target> (a pane id such as %3, a session id ($N) or a
#                                      session name, matched exactly, never as a prefix of another
#                                      session's), with the real tmux on the scenario's own tmux
#                                      server, from the scenario's own shell; the stub fires its
#                                      SessionEnd hooks and exits 0, which is how a scenario finishes
#                                      a stub's row; fails, with tmux's message, when tmux refuses,
#                                      and refuses when TMUX_TMPDIR is not the scenario's or TMUX is
#                                      set; it does not wait for the stub to end
#   write_mcp_config [<port>]          write $HOME/.claude/slack-mcp.json, the MCP config the stub's
#                                      session reads, naming http://127.0.0.1:<port>/mcp under the
#                                      server name slack-channel-router, as the package's install
#                                      writes it (default <port>: SCENARIO_PORT; setup writes it so)
#
# Labels and seeding (fmk mode seeding steps, under the "Seeding rules"
#   below; each runs both guards first)
#   ad_new_token [<instance-id> [<token>...]]
#                                      print a fresh launch token (16 lowercase hex characters, from
#                                      /dev/urandom) other than <instance-id>'s current launch token
#                                      in the store (when it has a row holding one) and other than
#                                      each <token>
#   ad_other_store_id                  print a 16-lowercase-hex store id other than the scenario
#                                      store's (`ad_store_id`): another agent-director store's id
#   ad_owner_label <token> <session-id> <instance-id> [<store-id>]
#                                      print the @ad_owner value agent-director writes,
#                                      `ad1 <token> <session-id> <instance-id> <store-id>`, where
#                                      <session-id> is the labelled session's own tmux id ($N) and
#                                      <store-id> is the scenario store's id unless given
#   ad_pane_label <token> <pane-id>    print the @ad_pane value, `<token> <pane-id>` (%N)
#   seed_leftover [-c <dir>] <name> <instance-id> <worker> [<arg>...]
#                                      a leftover: session <name>, labelled with an earlier launch of
#                                      <instance-id> (`ad_new_token <instance-id>`) and the store's
#                                      id; its worker pane carries @ad_pane `<that token> <pane id>`
#   seed_unlabelled [-c <dir>] <name> <worker> [<arg>...]
#                                      a session with no label and no @ad_pane
#   seed_env_only [-c <dir>] <name> <instance-id> <worker> [<arg>...]
#                                      a session with no label whose tmux environment holds only
#                                      the AGENT_DIRECTOR_INSTANCE_ID=<instance-id> it is given
#   seed_borrowed_name [-c <dir>] <name> <instance-id> <worker> [<arg>...]
#                                      another row's session holding <name> (a persona's session
#                                      name): labelled as `seed_leftover` labels, naming
#                                      <instance-id>, the other row's id, and the store's id
#   seed_other_store [-c <dir>] <name> <instance-id> <worker> [<arg>...]
#                                      another agent-director store's session: as `seed_leftover`,
#                                      but its label ends with an `ad_other_store_id` id
#                                      Each seed_* runs tmux new-session -d on the scenario's own
#                                      tmux server from the scenario's own shell (working directory
#                                      <dir>, default SCENARIO_ROOT; the pane runs <worker> with its
#                                      <arg>s), refuses a <name> that is taken or holds `.`, `:` or a
#                                      control character, reads the session's name, labels and
#                                      environment back through tmux, fails when one is not as made,
#                                      and prints `<session id> <pane id>`, then the token and the
#                                      store id for a labelled session; it also sets
#                                      SEEDED_SESSION_ID, SEEDED_PANE_ID, SEEDED_TOKEN and
#                                      SEEDED_STORE_ID (empty when none), which a call inside
#                                      `$( … )` does not keep
#
# The human's tmux steps (fmk mode). Each runs both guards first,
#   then the real tmux on the scenario's own tmux server, from the scenario's own shell, never
#   a CSCB process (it refuses when TMUX_TMPDIR is not the scenario's or TMUX is set); it reads
#   back the session, pane, option or server it changed and fails when the change is absent; none
#   reads a pane's text, and none sets base-index. <session> is a session id ($N) or a session
#   name, matched exactly (never as a prefix of another session's). Sending Enter into a held
#   stub's pane is `stub_press_enter` (above).
#   relabel_session <session> [<token>]
#                                      relabel a persona's own session with an earlier launch's
#                                      token: its @ad_owner keeps its instance id and ends with the
#                                      store's id, with <token> (default: `ad_new_token`, other than
#                                      the label's token and the row's current launch token; a given
#                                      <token> may be neither), and its worker pane (the pane whose
#                                      @ad_pane names it with the label's token) takes
#                                      `<token> <pane id>`; fails unless the session carries a valid
#                                      label of this store; prints `<session id> <pane id> <token>`
#                                      (and sets the SEEDED_* variables)
#   attach_viewer <session> [<viewer-name>]
#                                      a grouped viewer session on <session> (new-session -t; default
#                                      name <SCENARIO_TAG>_viewer_<n>, the first free <n>); prints its
#                                      session id
#   rename_session <session> <new-name>
#                                      rename the session (a <new-name> that is taken or holds `.`,
#                                      `:` or a control character is refused); prints its session id
#   set_remain_on_exit <session>       remain-on-exit on, as a window option, on every window of
#                                      <session>
#   ad_owner_global_set [<value>]      set the global @ad_owner value (`set-option -g`, one of the
#                                      three scopes agent-director's lookup reads: global, server,
#                                      global-window), which makes the lookup answer conflicting
#                                      labels; default <value>: `ad_owner_label <fresh token> $0
#                                      <SCENARIO_TAG>_global`; prints the value
#   ad_owner_global_unset              unset it (`set-option -gu`); fails unless the global, server
#                                      and global-window scopes then hold no @ad_owner value
#   respawn_worker_pane <pane-id|session> <command> [<arg>...]
#                                      `respawn-pane -k`: the pane (for a <session>, its worker pane,
#                                      the one whose @ad_pane names it, or its only pane) runs
#                                      <command> instead; fails unless the pane keeps its id, runs a
#                                      new process and the old one is gone within 10 s; prints
#                                      `<pane id> <new pane pid>`
#   restart_tmux_server [<session-name>]
#                                      kill-server on the scenario's tmux server, wait until its
#                                      process is gone, then start a new server with one detached
#                                      session (default name <SCENARIO_TAG>_restart) running tmux's
#                                      default command; prints `<new server pid> <session id>`
#   rebind_tmux_socket [<session-name>]
#                                      re-bind the scenario's socket path while the old server runs:
#                                      the old server's socket is moved to `<socket>.rebound-<n>`
#                                      (where it still answers), and a new server is started at the
#                                      socket path with one detached session (default name
#                                      <SCENARIO_TAG>_rebound_<n>); prints `<new server pid>
#                                      <session id> <moved socket path>` (the path also in
#                                      REBOUND_SOCKET). The trap stops both servers
#   end_session <session-id>           a human ending a leftover or a hand-made session by its
#                                      session id ($N): kill-session; fails unless it is gone
#
# Store statements and the human's agent-director actions (fmk mode; both
#   guards first). Each statement is one `ad_store_edit` UPDATE that names the row by
#   <instance-id> (letters, digits and `._:@-` only) and its row_version as read just before,
#   so an agent-director write in between leaves the row unwritten and the step failing; the
#   row is read before and after (a read-only sqlite3 query) and the step fails unless the
#   named columns hold their new values and every other column its old one. The pending row
#   with no launch start is `ad_store_pending_no_launch` (above).
#   ad_store_mark_finished <instance-id> <missing|ended>
# (scenario 10 part B): state <missing|ended>;
#                                      ended_at = now minus the stopping window, in whole seconds, in
#                                      the store's `YYYY-MM-DD HH:MM:SS` UTC layout; launch_started_at
#                                      NULL; row_version + 1. The window is [tmux]
#                                      stopping_window_seconds from $HOME/.config/agent-director/config.toml,
#                                      or agent-director's default (90) without one. Refuses unless
#                                      that ended_at is later, in whole seconds, than the creation of
#                                      the worker's session (read on the row's socket, under
#                                      SCENARIO_ROOT, by its recorded pane), so while the session is
#                                      younger than the window; prints the ended_at written
#   ad_store_seed_pending <instance-id> [<leftover-token>]
# (scenario 19): the persona's row made a `pending`
#                                      row beside a leftover, as a spawn whose process stopped before
#                                      its create leaves it: state `pending`; launch_started_at now (in
#                                      milliseconds); launch_token a fresh token other than the row's
#                                      current one and <leftover-token>; ended_at, pid,
#                                      proc_starttime, the server identity (tmux_server_pid,
#                                      tmux_server_started, tmux_server_starttime) and the pane
#                                      identity (pane_id, pane_pid, pane_starttime) NULL; row_version
#                                      + 1. A harness `status` read must then read `pending` with a
#                                      launch start; prints the token
#   ad_store_unusable_name <instance-id> <name>
# (scenario 25): a finished row's (`ended` or
#                                      `missing`) tmux_session_name set to <name>, which holds a `.`
#                                      and only letters, digits and `._-`; nothing else changes
#                                      (row_version included)
#   ad_kill_include_finished <instance-id>
#                                      a human's finished-row kill, agent-director-admin's
#                                      `kill-finished --instance-id <id>` (agent-director's own
#                                      `kill` takes no --include-finished), through
#                                      `ad_admin_capture`, as a direct child of the shell that calls
#                                      it: the scenario's own shell, or a subshell of it, which
#                                      `assert_no_cscb_include_finished` accepts. Sets AD_KILL_OUT (its
#                                      output, a file under SCENARIO_ROOT), AD_KILL_ERR and AD_KILL_RC
#                                      and prints the output; fails unless it exits 0 with a result
#                                      holding kill_sent and its invocation is in the shim's log.
#                                      agent-director-admin makes this kill
#                                      only for a finished row (`ended` or `missing`, as
#                                      `ad_store_mark_finished` leaves it) whose session is past the
#                                      starting-session bound ([tmux] starting_session_seconds in
#                                      $HOME/.config/agent-director/config.toml: 300 s by default, 60 s at
#                                      its safe minimum); before that it answers ErrSpawnNotResumable
#                                      (a live row) or ErrTmuxUnresponsive (a younger session), and
#                                      the step fails on that non-zero exit; a scenario that uses it
#                                      lowers that bound in its [tmux] table or waits the 300 s
#   ad_delete_unusable_row <instance-id>
#                                      scenario 25's step, the only agent-director `delete` the
# harness makes, through agent-director-admin
#                                      (`ad_admin_capture`): a human removing the row with the
#                                      unusable name; refuses unless the row's recorded session name
#                                      holds the `.` `ad_store_unusable_name` wrote. Reads AD's
#                                      busy_send coverage; only a covered, still-running worker gets
#                                      a negative delete control (ErrSpawnNotDeletable, row unchanged).
#                                      Finds exactly one session by recorded pane id, PID and live
#                                      start identity, failing fast with pane/owner metadata otherwise.
#                                      Foreign instance/store or pane labels refuse; missing labels
#                                      and token differences print expected/actual diagnostics.
#                                      Rechecks identity, ends the session by $N (and a surviving
#                                      identity-matched pane by %N), then waits SCENARIO_WORKER_END_S
#                                      for all recorded agent/issuer process identities to exit.
#                                      Existence comes from list-panes -a: tmux 3.2a can return 0
#                                      with empty fields from display-message/show-options on gone
#                                      targets. An absent pane or stopped server skips the stop;
#                                      other listing errors fail, and process exit still needs proof.
#                                      Uses AD's opaque start-identity and zombie/dead judgements;
#                                      on timeout reports every blocking stat identity and whether
#                                      the labelled session was found and ended (no cmdline/env).
#                                      Never targets the unusable name or signals a PID. Fails unless
#                                      `delete` exits 0 reporting the id `ok` and the row is gone
#
# The find-missing loop (fmk mode; only for a latched persona's row, which CSCB
#   makes no extra call for, as the host's find-missing loop marks it; an unlatched persona's
#   row is CSCB's own pending-row runs' to mark; both guards first)
#   run_find_missing_loop [<interval-s>]
#                                      start the loop in the background, a subshell of the scenario's
#                                      shell registered with `track_pid`: `find-missing`, with no
#                                      arguments, through the harness call (`ad`, the scenario HOME's
#                                      binary behind the shim), then a sleep of <interval-s> (default
#                                      SCENARIO_FIND_MISSING_INTERVAL_S, 30), and again, until it is
#                                      stopped or the trap ends it. Refuses when TMUX_TMPDIR is not
#                                      the scenario's or TMUX is set, and while a loop runs. Each run
#                                      writes run.<n>.out and run.<n>.err and one log line,
#                                      `run <n> TAB start <time> TAB end <time> TAB exit <status>`,
#                                      followed by its output's lines, indented (`  out| `,
#                                      `  err| `), to FIND_MISSING_LOOP_LOG
#                                      ($SCENARIO_ROOT/find-missing-loop/loop.log). Its calls'
#                                      parent is that subshell (the script's own command line, no
#                                      CSCB process), so CSCB's filters count none of them. Sets
#                                      FIND_MISSING_LOOP_PID and FIND_MISSING_LOOP_INTERVAL_S
#   stop_find_missing_loop [<timeout-s>]
#                                      SIGTERM the loop (a run in flight finishes and writes its log
#                                      line first); fail unless it is gone within <timeout-s>
#                                      (default 30)
#   find_missing_loop_runs             print how many runs the loop's log holds (0 when none)
#   wait_find_missing_runs <n> [<timeout-s>]
#                                      wait for <n> more runs than the log holds now; fails when the
#                                      loop is not running, stops, or is not that far within
#                                      <timeout-s> (default <n> intervals plus 60 s)
#
# 0.10.0 start and seeders (fmk mode). The 0.10.0 start is
#   setup's: a script that sets SCENARIO_AD_START=0.10.0 before sourcing gets 0.10.0's binary
#   behind the shim (`install_ad_010`) and no store, which 0.10.0's first `spawn` creates.
#   `install_ad_release` later runs the release's install.sh over it (the migration), then
#   re-shims and re-checks. Both seeders run both guards first, and refuse unless the binary
#   behind the shim, run by its own name, reports 0.10.0, no `install_ad_release` has run in
#   this shell and the store, if any, has no store_meta table (the release's install has
#   not run in this HOME).
#   seed_010_row <instance-id> <session-name> <dir> [<key>=<value>...]
#                                      one row made with 0.10.0's own `spawn` through the harness call
#                                      (`ad_capture`, from the scenario's shell): --cwd <dir>,
#                                      the legacy id flag, --tmux-session-name and a --label per
#                                      <key>=<value>; refuses a <session-name> that is taken, longer
#                                      than 64 bytes or holds `.`, `:`, `#` or a control character, and
#                                      a <dir> that is not an absolute path to a directory. Its worker
#                                      is the stub (`claude`), in the mode selected for <dir>:
#                                      `at-once` (selected here) unless the caller selected
#                                      another (`stub_mode`) first. 0.10.0's hooks
#                                      are shell form, and the stub fires them from their words.
#                                      Fails unless the session runs the stub; in `at-once` it then
#                                      waits (SCENARIO_SEED_REPORT_S, 60 s) until the row has
#                                      reported in (a live state other than `pending`). Prints
#                                      `<instance id> <session name> <session id> <pane id>` (and
#                                      sets SEEDED_SESSION_ID and SEEDED_PANE_ID)
#   seed_prepersona_fleet <config.json> <channel-id>=<channel-name>...
#                                      the pre-persona fleet: one `seed_010_row` per channel the
#                                      pre-persona config's `routes` names, in its order, with that
#                                      route's cwd (`~` and `~/` expanded against HOME; it must be
#                                      absolute), named and labelled as the published pre-persona
#                                      package (0.10.0) names and labels it: instance id
#                                      `cscb_<name>_<channel id>`, session
#                                      `slack_bot_<name>_<channel id>`, labels `service=cscb` and
#                                      `channel=<channel id>`, no `persona` label. <name> is the
#                                      package's normalizeChannelName of the channel's Slack name,
#                                      which it reads from Slack (conversations.info) and never from
#                                      config.json, so the caller gives it for every routed channel:
#                                      lowercased, each run of characters other than a-z and 0-9
#                                      turned into one `_`, leading and trailing `_` dropped; a name
#                                      that normalizes to nothing gives the package's bare forms,
#                                      `cscb_<channel id>` and `slack_bot_<channel id>`. ASCII names
#                                      only. Every route, its name and its directory are checked
#                                      before the first row is made. Prints one line per row,
#                                      `<channel id> <instance id> <session name> <session id>
#                                      <pane id>`
#
#   The human's filesystem steps (fmk mode; harness addition;
#   both guards first; no tmux or agent-director call)
#   repoint_symlink <link> <target>    re-point the existing symlink <link> to the existing
#                                      directory <target>, both under SCENARIO_ROOT (as written
#                                      and by real path; <link>'s directory by real path), by a
#                                      new link beside it renamed over it; fails unless <link>
#                                      then resolves to <target>'s real path. Refuses a <link>
#                                      or <target> outside SCENARIO_ROOT, a <link> that is not
#                                      a symlink, and a missing <target> or one that is not a
#                                      directory. A persona whose working_directory or
#                                      claude_config_dir is <link> then compares, by real path,
#                                      unequal to the row its last launch recorded (a real
#                                      cwd or config_dir mismatch, with no config edit)
#
#   CSCB processes and the tmux shim (see "CSCB processes and the tmux shim")
#   cscb_run <command> [<arg>...]      run <command> as a CSCB process (a CLI command of the package
#                                      under test or another, such as scenario 1's pre-persona CLI, or
#                                      a driver): recorded (role `run`), the tmux shim first on its
#                                      PATH; standard input, output and error pass through; return its
#                                      status. <command> is a program (not a function) and is itself
#                                      the CSCB process: run it directly or through `env`, never
#                                      through `timeout`, `bash -c` or another process that would
#                                      stay its parent. Registers SLACK_STATE_DIR (when under
#                                      SCENARIO_ROOT), so the trap stops a server it leaves there.
#                                      Works in shared mode too (no shim, no record)
#   tmux_shim_mode <mode> [<delay-s>]  set the tmux shim's mode (log, fail-kill, fail-create,
#                                      slow-create, wedge; `log` from setup on), and for slow-create
#                                      or wedge its delay in seconds (the shim's defaults: 15, 60),
#                                      by an atomic write of the mode file; the next call reads it
#   tmux_shim_mode fail-kill --targets <target>...
#                                      (a harness addition)
#                                      `fail-kill` limited to the targets given (session names,
#                                      session ids `$N`, pane ids `%N`): the mode file holds the mode
#                                      line, then one target per line, written atomically; only a
#                                      kill-session or kill-pane aimed at a listed target fails, and
#                                      every other call runs the real tmux (the shim's header states
#                                      the matching). Refuses --targets with another mode, no target,
#                                      and an empty target or one holding a control character. A
#                                      later `tmux_shim_mode` call replaces the list
#
#   Closing assertions and CSCB's agent-director calls (fmk mode; see "Closing assertions").
#   Each reads SCENARIO_TMUX_SHIM_LOG, SCENARIO_AD_SHIM_LOG and SCENARIO_CSCB_RECORD (a
#   subshell may point them at other files), takes only `call` lines (never a stub's `stop`
#   line), fails on a line not in the shims' format, and on failure prints each offending
#   line indented, then fails naming itself, how many lines and their numbers.
#   assert_no_server_tmux              fail on any tmux shim log line whose parent is a bot server
#                                      the scenario started; positive control: fail unless some line's
#                                      parent is an agent-director process that a CSCB process ran
#                                      (its PID that of an agent-director shim `call` line whose own
#                                      parent is a CSCB process, the latest such line at or before it,
#                                      and its argv[0] agent-director)
#   assert_no_cscb_include_finished    fail on any finished-row kill, agent-director-admin's
#                                      `kill-finished` or a `kill` carrying --include-finished (`-` or
#                                      `--`, with or without `=<value>`), whose parent is not the
#                                      scenario's own shell or a subshell of it (a command
#                                      substitution or pipeline element included): a parent whose
#                                      command line is the script's own (SCENARIO_SHELL_CMDLINE, quoted
#                                      as the shims quote it) and that no CSCB process held; positive
#                                      control: fail unless some invocation's parent is a bot server
#                                      the scenario started (its version probe)
#   assert_no_cscb_delete              fail on any `delete` invocation (agent-director-admin's, or an
#                                      earlier agent-director's) whose parent is not the scenario's
#                                      own shell or a subshell of it, as
#                                      assert_no_cscb_include_finished tells them (so a CSCB process
#                                      the record does not hold, a server refused before it wrote
#                                      server.pid included, fails it); the harness's own delete
#                                      (`ad_delete_unusable_row`) passes. No positive control
#   shim_verb_lines <verb>              print the agent-director shim's `call` lines of <verb>,
#                                      whatever their parent (the harness's and every CSCB
#                                      process's), over the whole log; runs no agent-director
#   cscb_ad_calls <verb> [<fragment>...]
#                                      print the agent-director shim's `call` lines whose parent is a
#                                      CSCB process, whose verb is <verb> (any verb when <verb> is
#                                      empty) and whose arguments, joined by single spaces, hold every
#                                      fixed-string <fragment> in order. The verb is the first word
#                                      after agent-director's global flags (--store-path, --home,
#                                      --tmux-command, taken from anywhere in the argv); the harness's
#                                      calls, the stub's lines and its stop line never count
#   cscb_ad_count <verb> [<fragment>...]
#                                      print how many lines `cscb_ad_calls` would print
#   wait_for_cscb_ad_call <count-before> <timeout-s> <step> <verb> [<fragment>...]
#                                      harness addition (scenarios 8 and 23, test-20, and
#                                      scenario 24, test-26): wait until
#                                      `cscb_ad_count <verb> [<fragment>...]` is above <count-before>
#                                      (taken by the caller before the step it waits on), then print
#                                      the next such line: `cscb_ad_calls`' line <count-before> + 1.
#                                      Fails naming <step> when the count is not above it within
#                                      <timeout-s>
#
# Scenario 10's harness additions (fmk mode). Each is a
#   harness addition; each runs `require_ci_image` first, and
#   `start_second_tmux_server` and the window copies of `cscb_ad_calls_between` and
#   `cscb_ad_count_between` also `require_scenario_home`, before any step. Scenario 10 writes
#   its `[tmux]` table with `write_ad_settings` (above). A harness
#   agent-director call under another tmux environment needs no helper: a prefix assignment
#   on the call (`TMUX_TMPDIR=<dir> ad_capture …`, `TMUX=<value> ad_capture …`) holds for
#   that one call only, from the scenario's own shell, and reaches the binary behind the shim.
#   start_second_tmux_server [<session-name>]
#                                      (harness addition) start
#                                      another tmux server, with the real tmux from the scenario's
#                                      own shell, on its own socket
#                                      `$SCENARIO_ROOT/tmux-second/tmux-<uid>/default`, with one
#                                      detached session (default name <SCENARIO_TAG>_second); it
#                                      names that socket with -S on every call, so the scenario's
#                                      own server is never touched, and the trap stops it with
#                                      every other tmux socket under SCENARIO_ROOT. Refuses when
#                                      TMUX_TMPDIR is not the scenario's or TMUX is set, and once
#                                      one was started; fails unless the socket then answers with
#                                      the new server's PID. Sets SECOND_TMUX_SOCKET and
#                                      SECOND_TMUX, the TMUX value that points at it
#                                      (`<socket>,<server pid>,<session number>`), and prints
#                                      SECOND_TMUX
#   (ad_shim_mark, with the latch scenarios' readers below, gives the marks for the two helpers
#   that follow)
#   cscb_ad_calls_between <from-mark> <to-mark|-> <verb> [<fragment>...]
#   cscb_ad_count_between <from-mark> <to-mark|-> <verb> [<fragment>...]
#                                      (harness addition)
#                                      `cscb_ad_calls` and `cscb_ad_count` over only the shim
#                                      log's lines after <from-mark> up to <to-mark> (`-`: up to
#                                      the log's end now), read from a copy of those lines under
#                                      SCENARIO_ROOT with the same CSCB process record
#   slack_record_mark <record>         (harness addition) print
#                                      the last `seq` of the Slack stub's record <record> (a file
#                                      under SCENARIO_ROOT; 0 when it holds none)
#   slack_label_posts <record> <label> [<after-seq>]
#                                      (harness addition) print the
#                                      text of each `chat.postMessage` the Slack stub recorded for
#                                      the token label <label> with a `seq` above <after-seq>
#                                      (default 0), in record order, one JSON string per line
#                                      (`jq -r` gives a post's text back)
#
# Scenario 26's harness additions (fmk mode). Each is a
#   harness addition.
#   SCENARIO_AD_OWNER_OPTION SCENARIO_AD_PANE_OPTION
#                                      (harness addition) the two
#                                      tmux option names agent-director labels a session and its
#                                      worker pane with, `@ad_owner` and `@ad_pane`, as the seeding
# helpers above set them; src/ names neither
#   restore_tmux_socket <moved-socket> (harness addition) undo
#                                      `rebind_tmux_socket`: both guards first, then, from the
#                                      scenario's own shell with the real tmux (it refuses when
#                                      TMUX_TMPDIR is not the scenario's or TMUX is set), it reads
#                                      the recorded server on <moved-socket> (a
#                                      `<socket>.rebound-<n>` socket under SCENARIO_ROOT/tmux, whose
#                                      server's own socket path is <socket>) with its sessions and
#                                      panes, ends the other server at <socket> (kill-server, then
#                                      waits until its process is gone; every tmux call names its
#                                      socket with -S, and the server at <socket> is ended only
#                                      when its PID is not the recorded server's, so the recorded
#                                      server is never the one ended), moves <moved-socket> back
#                                      to <socket>, and fails unless <socket> then answers with the
#                                      recorded server's PID and the same sessions, panes and pane
#                                      processes, each pane process still running; prints the
#                                      recorded server's PID and clears REBOUND_SOCKET
#   cscb_tmux_calls [<fragment>...]    (harness addition) print the
#                                      tmux shim's `call` lines whose parent is any CSCB process the
#                                      record holds at the line's time (a bot server, a `start` or
#                                      `stop` run, or a CLI command or driver run through
#                                      `cscb_run`), and whose words, joined by single spaces, hold
#                                      every fixed-string <fragment> in order; a line whose parent is
#                                      agent-director, the scenario's own shell or a stub is never
#                                      one. `assert_no_server_tmux` reads bot-server parents only
#   cscb_tmux_count [<fragment>...]    (harness addition) print how
#                                      many lines `cscb_tmux_calls` would print
#   end_worker_without_session_end <pane-id>
#                                      (harness addition) a worker
#                                      whose process ends with no SessionEnd: both guards first,
#                                      then, from the scenario's own shell with the real tmux (it
#                                      refuses when TMUX_TMPDIR is not the scenario's or TMUX is
#                                      set), it reads the pane's main process (#{pane_pid}; the stub
#                                      is that process) and sends it SIGKILL, so it runs no more of
#                                      its own code and fires no hook; nothing else is signalled.
#                                      Fails unless the pane is a live pane (%N) and its process is
#                                      gone within 10 s. agent-director's row is not touched: it
#                                      still reads live until a `find-missing` marks it, and with
#                                      remain-on-exit on the pane and its session remain. Prints
#                                      `<pane id> <ended pid>`
#   end_stub_mcp_session <pane-id>     (harness addition) a stub
#                                      worker's MCP session ended from the client's side: both
#                                      guards first, then, from the scenario's own shell with the
#                                      real tmux (it refuses when TMUX_TMPDIR is not the scenario's
#                                      or TMUX is set), it reads the pane's main process
#                                      (#{pane_pid}), refuses unless that process is the scenario's
#                                      stub ($SCENARIO_BIN/claude), finds the stub's one child
#                                      running the scenario's copy of the MCP session client
#                                      ($SCENARIO_BIN/stub-mcp-session.ts, `pgrep -P`) and sends
#                                      that child SIGTERM; the stub itself is never signalled.
#                                      Fails unless the pane is a live pane (%N), the stub runs
#                                      exactly one such client, the client is gone within 10 s and
#                                      the stub still runs. The bot server sees the session close;
#                                      agent-director's row is not touched. Prints `<pane id> <stub
#                                      pid> <ended client pid>`
#
# Readers for the latch scenarios (fmk mode; harness additions). The
#   agent-director readers are built on `cscb_ad_calls`'s filter: only `call` lines whose
#   parent is a CSCB process, so the harness's calls, the stub's own `status` reads and its
#   stop line never count. A mark is a log position, the number of lines the log held when
#   it was taken (0 for no log); a line is after <from-mark> when its line number is greater,
#   and up to <to-mark> when it is not greater; `-` is no bound. Each time is the shim line's
#   time field (seconds since the epoch, six decimals; the agent-director shim's header
#   states it). An agent-director row prints, TAB-separated:
#     <position> TAB <time> TAB <ppid> TAB <verb> TAB <instance id, or -> TAB <arguments>
#   where <position> is the line number in SCENARIO_AD_SHIM_LOG, <ppid> the CSCB process that
#   ran the call, <instance id> the value of the call's --instance-id (`--flag value`
#   or `--flag=value`) and <arguments> the words after the verb, `printf %q`-quoted, joined by
#   single spaces.
#   ad_shim_mark                       print the agent-director shim log's position now
#   tmux_shim_mark                     print the tmux shim log's position now
#   ad_cscb_calls <instance-id|*> [<from-mark> [<to-mark> [with-pid]]]
#                                      print the rows of the CSCB-parented calls whose instance id is
#                                      exactly <instance-id> (never one it is a prefix of), or, for
#                                      `*`, of every CSCB-parented call that carries an instance id,
#                                      in log order; with-pid appends the invocation PID as field 7
#                                      for exact AD trail correlation (the default six fields stay fixed)
#   wait_for_ad_cscb_call <instance-id> <verb> <min-count> <timeout-s> [<step>]
#                                      wait until `ad_cscb_calls <instance-id>` holds at least
#                                      <min-count> rows of <verb> (a count over the whole log); fail,
#                                      naming <step> and the count found, when not within <timeout-s>
#   ad_cscb_verb_between <verb> <from-mark> <to-mark>
#                                      print the rows of the CSCB-parented calls of <verb> between the
#                                      two marks, for a verb that carries no instance id (find-missing,
#                                      list, version)
#   ad_mark_caller <tick> [<from-mark> [<by> [<through-mark>]]]
#                                      from 0.18.0, every call that could have made an
#                                      `ad.find_missing.tick` record <tick> (one JSON object; the
#                                      record names no caller): each shim `call` line after
#                                      <from-mark>, started before the tick's millisecond ends and,
#                                      given <by> (a time with six decimals), at or before <by>, whose
#                                      verb could make a tick of its `source` (ad_find_missing:
#                                      find-missing or sweep; ad_recovery: list, or status, get or
#                                      pause naming the row). Prints one candidate per line, in log
#                                      order:
#                                        <position> TAB <time> TAB <ppid> TAB <verb> TAB <cscb|other>
#                                      and returns 1 when no line could have made it. AD commits the
#                                      mark before it stamps the tick, so a call that started after
#                                      the marking call can still be a candidate: no one candidate is
#                                      known to be the marking call, so a caller asserts its claim
#                                      over every line.
#                                      Pass as <by> the time an observation of the mark had ended (a
#                                      read that returned missing): a call started after it cannot
#                                      have made the mark. An optional physical <through-mark> taken
#                                      after a passive missing read excludes a later verifier get,
#                                      even when audit emission gives the tick a later timestamp.
#                                      List filters must admit the tick's prior
#                                      state and the row's current labels. The optional sidecar
#                                      <shim-log>.ends pairs end upper bounds to original call byte
#                                      offsets, PID, PPID and start. Drop only a valid end strictly
#                                      before the START of the tick's millisecond: E < tick_ms * 1000,
#                                      both in integer epoch microseconds. Equal, same-ms, later,
#                                      missing or unusable ends retain the call. Read complete
#                                      snapshots without waiting for observers. These comparisons
#                                      assume one continuous shared kernel CLOCK_REALTIME, with no
#                                      scenario clock steps. Historical labels remain unavailable,
#                                      and remaining candidates may overlap: fail
#                                      ambiguous when they have different parents and any is not
#                                      CSCB's. List limits/display filters cannot be reconstructed.
#   ad_confirmed_mark_callers <get-row> <prior-state> <from-mark> <through-mark>
#                                      every caller that could have made a confirmed missing mark,
#                                      bounded by confirmations.state.confirmed_at and the passive
#                                      observation's physical cut before the verifier's get. Unlike
#                                      a tick, a confirmation does not identify the verb family: use
#                                      the union of read/pause recovery and find-missing/sweep calls.
#                                      Same selectors, ownership ambiguity and exact optional ends
#                                      as ad_mark_caller; only ends strictly before the confirmation
#                                      millisecond exclude calls. Prints the same five columns plus
#                                      the CLI PID and its exact end upper bound in microseconds
#                                      (`-` when unknown). This is store evidence, never a fake tick.
#   ad_mark_time_ms <utc-millisecond-stamp>
#                                      parse a required UTC millisecond timestamp to epoch ms
#   ad_pending_mark_ticks <instance-id> <from-ms>
#                                      raw state-bearing recovery ticks in the episode; validate
#                                      timestamps before the lower bound and leave wrong fields
#                                      and duplicates for the caller to reject
#   ad_mark_producer_gone <cli-pid>       read-only ESRCH/zombie proof of process completion;
#                                      live/reused/inaccessible PIDs remain unknown
#   ad_mark_producers_finished <seven-column-callers>
#                                      every candidate has an exact completion upper bound or
#                                      read-only gone proof; absence of a sidecar proves nothing
#   tmux_shim_targets <session-name|session-id|window-id|pane-id> [<from-mark> [<to-mark>]]
#                                      print, for each tmux shim `call` line between the marks (every
#                                      line of that log is a CSCB process's or agent-director's for
#                                      one), one row per command of the call (chained commands each
#                                      read, after tmux's global options, as tmux-shim.sh reads them)
#                                      that reads from (capture-pane, pipe-pane), types into
#                                      (send-keys, send-prefix, paste-buffer), kills (kill-session,
#                                      kill-window, kill-pane) or respawns (respawn-pane,
#                                      respawn-window) a target given with -t that names the target:
#                                        <position> TAB <time> TAB <ppid> TAB <command> TAB <-t value> TAB <words>
#                                      A command is matched by its name, alias or an unambiguous
#                                      prefix, as tmux matches it, and its options are read as tmux
#                                      3.2a to 3.4 read them (send-keys' -c <client> included), so an
#                                      option's argument before -t never ends the scan. A pane id (%N)
#                                      names the pane given exactly; a window id (@N) names the window
#                                      given exactly, as the -t value's window part (after its first
#                                      `:`, or the whole value when it has none, up to its first `.`:
#                                      `@N`, `@N.0`, `<session>:@N`), so `@1` never names `@12`; for a
#                                      session, the -t value's session part (before its
#                                      first `:`, or its first `.` when it has none) names it when it
#                                      is the session id ($N) given, or `=<name>` or `<name>` for the
#                                      name given, or, written without `=`, a prefix of the name given
#                                      (which tmux resolves to it when no session holds that exact
#                                      name). A command that names no target is not printed
#   slack_posts <channel> [<record>]   print the text of every chat.postMessage to <channel> in the
#                                      Slack stub's record (default SCENARIO_SLACK_RECORD), in record
#                                      order, each whole (the stub keeps it whole, with token-like text
#                                      redacted) and followed by a NUL byte; read them with
#                                      `slack_posts <channel> > <file>` then `mapfile -d '' -t <array> < <file>`.
#                                      Fails when the record is not a file. Works in shared mode too
#   ad_trail_events <event> [<instance-id>]
#                                      both guards first; print agent-director's trail records
#                                      ($HOME/.config/agent-director/ad-trail.jsonl) whose `event` is <event>
#                                      and, when given, whose `instance_id` is <instance-id>, one
#                                      JSON object per line, in trail order (none when there is no
#                                      trail; a line that is not JSON, a record still being written, is
#                                      skipped). Read-only: it never writes
#   ad_missing_tick <instance-id> [<after-ms>]
#                                      print the first `ad.find_missing.tick` record that marked
#                                      <instance-id> missing at or after <after-ms> (epoch ms);
#                                      return 1 when there is none
#
#   The Slack stub's pushes and the stub MCP session's records (both modes; harness additions,
#). Each helper here is a harness addition that works in both
#   modes: it runs `require_ci_image` as its first step and never `require_scenario_home` (a
#   shared-mode script has no scenario HOME), and reads and writes only under SCENARIO_ROOT. A
#   setting it needs that is unset or bad fails the step at once, with its reason; it never waits
#   out a bound on one. None touches HOME, ~/.claude, a state dir's files or port 3100, and none
#   runs agent-director, tmux or sqlite3.
#   SCENARIO_STUB_DIR                  (harness addition, both modes) the directory holding the
#                                      scenario's stub worker and its copy of the MCP session
#                                      client (fixtures/stub-mcp-session.ts; a regular file, not a
#                                      symlink, as Bun runs a symlinked client from its target's
#                                      directory), under SCENARIO_ROOT
#                                      as written and by real path: SCENARIO_BIN in fmk mode (setup
#                                      sets it); a shared-mode script sets it to the directory it
#                                      copied the stub and the client into. The client keeps its
#                                      records there
#   SCENARIO_SLACK_STUB_URL            (harness addition, both modes) the Slack stub's loopback
#                                      base URL, exactly `http://127.0.0.1:<port>` (no path, no
#                                      trailing `/`; never port 3100); the script sets it once the
#                                      stub's ready file exists
#   SCENARIO_STUB_DELIVERIES_PREFIX SCENARIO_STUB_REQUESTS_PREFIX SCENARIO_STUB_RESULTS_PREFIX
#   SCENARIO_STUB_RECORD_SUFFIX        (harness addition, both modes) the names of the client's
#                                      three records of a working directory in SCENARIO_STUB_DIR,
#                                      `<prefix><key>.jsonl` (`stub-mcp-deliveries.`,
#                                      `stub-mcp-requests.`, `stub-mcp-results.`), as
#                                      fixtures/stub-mcp-session.ts names them. <key> is the
#                                      lowercase hex SHA-256, all 64 characters, of the working
#                                      directory's real path (`realpath -e`), hashed with no
#                                      trailing newline; a directory that does not resolve fails
#                                      the step
#   slack_stub_push [--expect-refused] <label> <event-json> [<flag>]
#                                      (harness addition, both modes) push one Slack `events_api`
#                                      envelope carrying <event-json> (the inner event, which must
#                                      be a JSON object) over the WebSocket the token label <label>
#                                      opened last: `POST $SCENARIO_SLACK_STUB_URL/_push`, bounded
#                                      at SCENARIO_SLACK_PUSH_S (10 s). <flag> sets the payload's
#                                      `is_ext_shared_channel`: not given (or empty), `false`;
#                                      `omit`, left out of the payload; any other JSON value
#                                      (`true`, `false`, `"yes"`, `null`, `1`), sent as given; a
#                                      <flag> that is neither fails. Prints the envelope ID on a
#                                      sent push; fails, naming <label> and the stub's reason,
#                                      when the stub refuses the push (any answer but HTTP 200
#                                      with `ok: true`) or does not answer in time. The stub's
#                                      record gains a `push` line per sent push and a
#                                      `push-refused` line per refusal (its header states both).
#                                      With --expect-refused (a positive control, such as a push
#                                      to a label with no open WebSocket): succeeds only when the
#                                      stub refuses the push, printing its reason (`no-open-socket`
#                                      for that label) and no FAIL line; fails when the push is
#                                      sent, or when the stub does not answer or answers without a
#                                      reason
#   stub_session_deliveries <dir>      (harness addition, both modes) print the delivery record of
#                                      the working directory <dir> (a directory under
#                                      SCENARIO_ROOT, as written and by real path): every channel
#                                      notification the stub's MCP session received there, one
#                                      JSON object per line, as recorded, in record order; only
#                                      complete lines. Prints nothing when there is no record yet.
#                                      Read-only
#   stub_session_call <dir> <tool> <json-args> [arguments-file]
#                                      (harness addition, both modes) call the MCP tool <tool>
#                                      (1 to 128 letters, digits, `_`, `-` or `.`) with
#                                      <json-args> (a JSON object) over the session of the stub
#                                      working in <dir> (as for stub_session_deliveries): appends
#                                      one request line with an ID unique in the scenario (the
#                                      calling process's PID, its clock to the microsecond and a
#                                      random number, so a call in `$( … )` or another subshell
#                                      gets its own) to the directory's request file, in one write
#                                      of the whole line (at most SCENARIO_STUB_REQUEST_MAX_BYTES,
#                                      4000 bytes), so the client never reads part of it; then
#                                      polls the results record every SCENARIO_POLL_S for that
#                                      ID's result line, at most SCENARIO_STUB_CALL_S (30 s), and
#                                      prints it as recorded: `{"id","isError","text"}`, with
#                                      `"error"` when the call ended without a tool result. Fails,
#                                      naming <tool>, the request ID and <dir>, when no result
#                                      line comes in time; an `isError: true` result is the
#                                      scenario's to judge, not a failure. Writes only the request
#                                      file, in SCENARIO_STUB_DIR. With `arguments-file`, for
#                                      arguments too long for one line: first writes them whole
#                                      to a new `stub-mcp-arguments.<key>.<id>.json` there (at
#                                      most SCENARIO_STUB_ARGUMENTS_MAX_BYTES), and the request
#                                      line names that file instead of carrying them; their
#                                      content is never printed
#   stub_session_list_tools <dir>      list the negotiated tools over the same MCP session.
#                                      Uses a tools/list method request, never a tool name.
#                                      The same bounded record exchange returns the tools
#                                      array as JSON in the result's text field.
#
# Line builders (every fragment is quoted from src/; <ref> is `persona_ref`):
#   persona_start_match   `[slack] persona-start: personas[<index>] <ref>`
#                         (src/persona-bringup-controller.ts bringUp, format
#                         src/persona-diagnostics.ts formatPersonaDiagnostic)
#   session_connected_match
#                         `[slack] Session connected: persona <ref>` (src/server.ts
#                         handleInitialized). The barrier's position form also reads
#                         `[slack] persona <ref>: MCP session dropped` (src/persona-bringup-controller.ts
#                         createNotUpSessionDropper)
#   skip_match            `[slack] dry-run: skipping spawn for <ref>`, then ` cwd=<cwd>` when given
#                         (src/session-manager.ts spawnForPersona)
#   completion_match      `[slack] startupSessionManager: complete — <n> persona(s):`
#                         (src/session-manager.ts startupSessionManager)
#   counts                `personas: <added> added, <removed> removed, <destructive> destructively
#                         modified, <in_place> modified in place, <credentials> with changed
#                         credentials; server-wide settings: <settings> changed`; fields
#                         added, removed, destructive, in_place, credentials, settings, each 0
#                         unless given (src/reload-plan.ts renderChangePlanCounts)
#   preview_header_match  `[slack] reload-preview: `, then the counts field
#                         (src/reload-plan.ts renderPreviewLogLines; only the header holds the counts)
#   applied_match         `[slack] reload-applied:`, then `(<counts>)`, then the record path quoted,
#                         `"<state dir>/config.json.last-applied"` (src/reload-apply.ts renderAppliedLogLine)
#   destructive_match     `DESTRUCTIVE: persona <ref>`, then ` <setting> changed` (src/reload-plan.ts
#                         destructiveLine; matches the pending-file line and its reload-preview log line)
#
# Whole values: a scenario that compares a value src/ exports in full (a
# notice text, class label, version or settings value) takes it from
# fixtures/fmk-texts.ts, the one value printer, run in the scenario's own
# shell: `V="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" <entry> [<arg>...])"
# || fail …`. A value no entry prints yet gets a named entry there, never a
# second printer (see the printer's header).
#
# `start` runs with SLACK_BOT_TOKEN, SLACK_APP_TOKEN and CSCB_PERSONA unset,
# and with SLACK_DRY_RUN=1 unless `--live` is passed (then SLACK_DRY_RUN is
# unset). Any other variable the scenario exports reaches the daemon.
#
# Waiting: the reload tick runs 5 s after the previous pass and is not
# overridable, so wait with `wait_for_*` / `wait_until` and a stated bound,
# never with a fixed sleep. server.log is appended across starts in one state
# dir: to see a start's own lines, take `count_log` before it and
# `wait_for_count` for one more after it.
#
# PIDs: `stop_server` forgets its daemon's PID once the daemon is gone, and
# `stop_tracked_pid` forgets a tracked PID once it is gone (the CSCB process
# record keeps every CSCB process, with its window). Before the trap stops or
# kills any PID it confirms the process is still the scenario's: a child of
# this shell, or a process whose environment holds this scenario's
# SCENARIO_ROOT. A PID the system reused for another process is left alone.
#
# Closing assertions (fmk mode). Every fmk script
# ends with `assert_no_server_tmux`, `assert_no_cscb_include_finished` and
# `assert_no_cscb_delete`, in its own shell, whatever the tmux shim's mode.
# The trap enforces it, after it has set the shim back to `log` and stopped
# every server (its `stop` runs are CSCB processes, logged like any other):
# - a script that exits 0 without all three having passed in its own shell
#   over the scenario's own logs and record fails;
# - when all three passed, the trap runs them again over the whole logs, so a
#   violating line written after them (while the trap stopped a server, for
#   example) fails the run, its FAIL line saying it came after the closing
#   assertions.
# Shared-mode scripts (test-5 to test-12, test-29 and test-30) have no closing
# assertions, no tmux shim and no record.
#
# Seeding rules (fmk mode, agent-director's handoff rev 15 and
# rev 17). The harness seeds and relabels sessions from the scenario's own
# shell, never through a CSCB process, and:
# - every @ad_owner label it seeds or relabels ends with the scenario store's
#   own store id (`ad_store_id`), unless the step seeds another store's
#   session (`seed_other_store`): agent-director reads a label with another id
#   as another agent-director store's and never acts on it;
# - every leftover it seeds or relabels carries @ad_pane = `<the label's token>
#   <the pane's id>` on its worker's pane, as a leftover agent-director made
#   does: agent-director finds a leftover's pane only through that label;
# - a session seeded by hand for agent-director to adopt after a lost create
#   reply would carry @ad_pane = `<the row's launch token> <the pane's id>`;
#   no scenario seeds one, so no helper makes one;
# - lost-create-reply scenarios postpone SessionStart until their timeout read;
#   hook re-fire settles the row once agent-director has adopted its process;
# - no helper sets base-index: no agent-director verb depends on pane indices.
#
# Exit hooks receive the current scenario exit status as their first argument.
# `on_exit <function>` registers extra cleanup (removing files
# outside SCENARIO_ROOT, for example). The trap runs the hooks in registration
# order, each in a subshell, after every server and tracked process is
# stopped (and, in fmk mode, the scenario's tmux server: a kill-server on
# every tmux socket under SCENARIO_ROOT, then SIGKILL for any of its tmux
# processes left; one still running fails the run) and before SCENARIO_ROOT
# is removed; on success and on failure alike. A hook that exits non-zero (or calls `fail`) turns a passing run
# into a failed one; a hook's failure never stops the rest of the cleanup.
#
# Don't call a function that can fail inside `$( … )` unless the assignment
# stands alone (`dir="$(make_workdir a)"`): `set -e` then ends the script on
# its non-zero status, and the FAIL line it printed still reaches the runner.
#
# No token literal anywhere under tests/ (tests/secrecy-audit.test.ts): fake
# tokens come only from `fake_token`, which builds them at runtime.
#
# Don't replace the EXIT trap; register a background process with
# `track_pid` and extra cleanup with `on_exit` instead.

# The image marker, before any other step: no scratch root, port or trap
# outside a cscb-ci image.
if [[ ! -e /etc/cscb-ci-image ]]; then
    echo "FAIL: ${TEST_NAME:-$(basename "$0" .sh)}: refused: /etc/cscb-ci-image is absent; scenario.sh runs only in a cscb-ci image (/ci)" >&2
    exit 1
fi

set -euo pipefail

if [[ -z "${TEST_NAME:-}" ]]; then
    TEST_NAME="$(basename "$0" .sh)"
fi

# The installed CLI (Test 1 installs the package into /test-repo).
SCENARIO_REPO="${SCENARIO_REPO:-/test-repo}"
SCENARIO_CLI="${SCENARIO_CLI:-${SCENARIO_REPO}/node_modules/.bin/claude-slack-channel-bots}"

# The installed package under test, as the value printer (fixtures/fmk-texts.ts)
# and the drivers (fixtures/driver.ts, fixtures/fmk-driver.ts) read it.
export CSCB_PKG_DIR="${SCENARIO_REPO}/node_modules/claude-slack-channel-bots"

# Poll interval of every wait, in seconds.
SCENARIO_POLL_S="0.2"

# Bound on the daemon exiting after `stop` reports success, in seconds.
SCENARIO_STOP_WAIT_S=15

# Bound on the CLI's `stop` itself, in seconds (as the trap's stop).
SCENARIO_STOP_CLI_S=90

# Bound on the burst-shard broker client, in seconds.
SCENARIO_START_CLI_S=90

# 0 withholds generic failure evidence; checked hooks may read this as a line count.
SCENARIO_LOG_TAIL_LINES=40

# The separator between a matcher's fragments (ASCII unit separator).
SCENARIO_SEP=$'\x1f'

# src/reload-fingerprint.ts PENDING_FILE_HEADER.
PENDING_HEADER='claude-slack-channel-bots: pending configuration change (written by the server)'

# The integration fixtures (stub-claude.sh, agent-director-shim.sh, drivers).
SCENARIO_FIXTURES="$(cd "$(dirname "${BASH_SOURCE[0]}")/../fixtures" && pwd)"

# The image's agent-director files (docker/Dockerfile.test.base): the
# release's binary, its operator tool agent-director-admin and its install.sh
# (from agent-director's tree at the release tag), and agent-director
# 0.10.0's binary.
SCENARIO_RELEASE_BIN=/opt/agent-director/bin/agent-director
SCENARIO_RELEASE_ADMIN=/opt/agent-director/admin/agent-director-admin
SCENARIO_RELEASE_INSTALL_SH=/opt/agent-director/install/install.sh
SCENARIO_RELEASE_RECORD=/opt/agent-director/client/release.json
SCENARIO_LEGACY_AD_ROOT=/opt/agent-director-0.17.0
SCENARIO_AD_010_BIN=/opt/agent-director-0.10.0/bin/agent-director

# The agent-director shim and the whole line that marks it.
SCENARIO_AD_SHIM_SRC="${SCENARIO_FIXTURES}/agent-director-shim.sh"
SCENARIO_AD_SHIM_MARKER='# CSCB_CI_AGENT_DIRECTOR_SHIM_MARKER'

# The agent-director version stand-in (harness addition, scenarios 8 and 23)
# and the whole line that marks it.
SCENARIO_AD_STAND_IN_SRC="${SCENARIO_FIXTURES}/ad-version-stand-in.sh"
SCENARIO_AD_STAND_IN_MARKER='# CSCB_CI_AD_VERSION_STAND_IN_MARKER'

# Bound on each tmux kill-server the trap sends, and on the scenario's tmux
# processes exiting after it, in seconds.
SCENARIO_TMUX_STOP_S=10

# The tmux shim, the whole line that marks it, and its modes
# (fixtures/tmux-shim.sh states what each does).
SCENARIO_TMUX_SHIM_SRC="${SCENARIO_FIXTURES}/tmux-shim.sh"
SCENARIO_TMUX_SHIM_MARKER='# CSCB_CI_TMUX_SHIM_MARKER'
SCENARIO_TMUX_SHIM_MODES=(log fail-kill fail-create slow-create wedge)

# The stub worker's modes (fixtures/stub-claude.sh states what each does),
# its MCP session client, and the file of its mode selections beside it.
STUB_MODE_AT_ONCE=at-once
STUB_MODE_SILENT=silent
STUB_MODE_MANUAL_START=manual-start
SCENARIO_STUB_MODES=("${STUB_MODE_AT_ONCE}" "${STUB_MODE_SILENT}" "${STUB_MODE_MANUAL_START}")
# Harness additions: the stub mode that writes
# its transcript only at the first message after reporting in, and the
# stub's exit sentinel line (fixtures/stub-claude.sh SENTINEL), which a
# scenario types with `stub_type_line` or `stub_type_exit`.
STUB_MODE_TRANSCRIPT_ON_FIRST_MESSAGE=transcript-on-first-message
SCENARIO_STUB_MODES+=("${STUB_MODE_TRANSCRIPT_ON_FIRST_MESSAGE}")
STUB_EXIT_SENTINEL=__CSCB_TEST_EXIT__
SCENARIO_STUB_MCP_SRC="${SCENARIO_FIXTURES}/stub-mcp-session.ts"
SCENARIO_STUB_MODES_NAME=stub-claude-modes
# The file of the stub's report-in delay settings beside it (`stub_report_delay`).
SCENARIO_STUB_DELAYS_NAME=stub-claude-report-delays

# Harness addition (scenario 24, and scenario 13): the stub mode that answers
# `pause`'s `/exit` with SessionEnd and lingers until `stub_release`, the
# marker a lingering stub writes beside itself (this prefix, then its PID),
# and the default bound on a released stub exiting, in seconds.
STUB_MODE_LINGER_ON_EXIT=linger-on-exit
SCENARIO_STUB_MODES+=("${STUB_MODE_LINGER_ON_EXIT}")
SCENARIO_STUB_LINGER_PREFIX=stub-claude-lingering.
SCENARIO_STUB_RELEASE_S=10

# Harness addition (test-21): the stub mode that answers `pause`'s `/exit`
# as Claude Code does, with SessionEnd, its MCP session closed and exit 0.
STUB_MODE_EXIT_ON_PAUSE=exit-on-pause
SCENARIO_STUB_MODES+=("${STUB_MODE_EXIT_ON_PAUSE}")

# b.iy3: real registered hooks, delayed receipt, no synthetic AD state.
STUB_MODE_DISPLAYED_STATES=displayed-states
SCENARIO_STUB_MODES+=("${STUB_MODE_DISPLAYED_STATES}")

# The MCP server name the package's install writes into slack-mcp.json
# (src/config.ts MCP_SERVER_NAME).
SCENARIO_MCP_SERVER_NAME=slack-channel-router

# The closing assertions every fmk script ends with.
SCENARIO_CLOSING_ASSERTIONS=(assert_no_server_tmux assert_no_cscb_include_finished assert_no_cscb_delete)
# These exact entrypoints have no CSCB server. Tests 43 and 107 use their
# recorded teardown caller; D1 uses its delivery controls. All others keep
# the server-backed assertions above.
case "${TEST_NAME}" in
    test-43-fmk-displayed-legacy | test-107-fmk-real-legacy-input)
        SCENARIO_CLOSING_ASSERTIONS=(assert_no_server_tmux assert_legacy_teardown_no_finished assert_no_cscb_delete)
        ;;
    test-41-fmk-real-codex | test-111-fmk-real-codex-ai-ac11 | test-112-fmk-real-codex-ai-ac12 | test-115-fmk-real-codex-ai-ac15 | test-120-fmk-real-codex-ai-ac20 | test-206-fmk-real-codex-ai-ac106)
        SCENARIO_CLOSING_ASSERTIONS=(assert_codex_d1_safety)
        ;;
esac

# agent-director's default stopping window, in seconds (DefaultStoppingWindowSeconds
# in its internal/config/tmux.go), used when the scenario HOME's config.toml
# sets none.
SCENARIO_AD_DEFAULT_STOPPING_WINDOW_S=90

# run_find_missing_loop's default interval in /ci, in seconds (the host's loop
# runs every 300 s).
SCENARIO_FIND_MISSING_INTERVAL_S=30

# Bound on a seed_010_row worker that reports in at once doing so, in seconds.
SCENARIO_SEED_REPORT_S=60

# The agent-director version the 0.10.0 seeders run on.
SCENARIO_AD_010_VERSION=0.10.0

# fmk mode: 1 when TEST_NAME carries `-fmk-` (set on source).
SCENARIO_FMK=0

_SCENARIO_STATE_DIRS=()   # every state dir a `start` ran in
_SCENARIO_SERVER_PIDS=()  # daemon PIDs a start reported and no stop_server saw gone
_SCENARIO_TRACKED_PIDS=() # background processes registered with track_pid
_SCENARIO_EXIT_HOOKS=()   # functions registered with on_exit
_SCENARIO_BEFORE_CLEANUP_HOOKS=() # observations while native panes still exist
_SCENARIO_FAILURE_HOOKS=() # retention after the final exit status is known
_SCENARIO_BEFORE_START_HOOKS=() # read-only evidence observers registered by real scenarios
_SCENARIO_LIVE=0          # 1 once a start ran with --live
_SCENARIO_STATE_COUNT=0
_SCENARIO_START_COUNT=0
_SCENARIO_INSTALL_COUNT=0 # install.sh runs
_SCENARIO_AD_COUNT=0      # ad_capture calls
_SCENARIO_CLOSED=()       # closing assertions that passed in the script's own shell
_SCENARIO_SEED_COUNT=0    # sessions the harness named by default (viewers, restarts, re-binds)
_SCENARIO_FM_LOOP_PID=""  # the find-missing loop's PID while it runs

fail() {
    echo "FAIL: ${TEST_NAME}: $1" >&2
    exit 1
}

# ---------------------------------------------------------------------------
# Guards
# ---------------------------------------------------------------------------

require_ci_image() {
    [[ -e /etc/cscb-ci-image ]] \
        || fail "${1:-require_ci_image}: refused: /etc/cscb-ci-image is absent; this step runs only in a cscb-ci image"
}

require_scenario_home() {
    local step="${1:-require_scenario_home}" real_root real_home
    [[ -n "${SCENARIO_ROOT:-}" && -d "${SCENARIO_ROOT}" ]] \
        || fail "${step}: refused: SCENARIO_ROOT '${SCENARIO_ROOT:-}' is not a directory"
    [[ "${HOME:-}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "${step}: refused: HOME '${HOME:-}' is not under SCENARIO_ROOT ${SCENARIO_ROOT}"
    real_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" \
        || fail "${step}: refused: cannot resolve SCENARIO_ROOT ${SCENARIO_ROOT}"
    real_home="$(realpath -e -- "${HOME}" 2> /dev/null)" \
        || fail "${step}: refused: HOME ${HOME} does not exist"
    [[ "${real_home}" == "${real_root}"/* ]] \
        || fail "${step}: refused: HOME ${HOME} resolves to ${real_home}, which is not under SCENARIO_ROOT ${real_root}"
}

# ---------------------------------------------------------------------------
# PIDs
# ---------------------------------------------------------------------------

pid_alive() {
    local pid="$1" state
    [[ "${pid}" =~ ^[0-9]+$ ]] || return 1
    kill -0 "${pid}" 2>/dev/null || return 1
    # A zombie is dead but still answers kill -0 until it is reaped. The
    # state is the field after the parenthesised command name.
    state="$(sed -E 's/^.*\) ([A-Za-z]).*$/\1/' "/proc/${pid}/stat" 2>/dev/null || true)"
    [[ "${state}" != "Z" ]]
}

_scenario_pid_gone() {
    ! pid_alive "$1"
}

# True when <pid> is gone or is no longer the scenario's (reused).
_scenario_pid_not_ours() {
    ! _scenario_pid_ours "$1"
}

# True when <pid> is live and still the scenario's own: a child of this
# shell, or a process whose environment names this SCENARIO_ROOT (the
# variable is exported before any process is started, so the daemons and
# every exec'd background process inherit it). A reused PID is neither.
_scenario_pid_ours() {
    local pid="$1" ppid
    pid_alive "${pid}" || return 1
    ppid="$(sed -n 's/^PPid:[[:space:]]*//p' "/proc/${pid}/status" 2>/dev/null || true)"
    [[ "${ppid}" == "$$" ]] && return 0
    [[ -n "${SCENARIO_ROOT:-}" ]] || return 1
    { tr '\0' '\n' < "/proc/${pid}/environ"; } 2>/dev/null \
        | grep -qxF -- "SCENARIO_ROOT=${SCENARIO_ROOT}"
}

# _scenario_drop <array-name> <pid>: remove every copy of <pid> from the array.
_scenario_drop() {
    local -n _scenario_drop_list="$1"
    local keep=() p
    for p in ${_scenario_drop_list[@]+"${_scenario_drop_list[@]}"}; do
        [[ "${p}" == "$2" ]] || keep+=("${p}")
    done
    _scenario_drop_list=(${keep[@]+"${keep[@]}"})
}

# _scenario_add <array-name> <pid>: append <pid> unless the array holds it.
_scenario_add() {
    local -n _scenario_add_list="$1"
    local p
    for p in ${_scenario_add_list[@]+"${_scenario_add_list[@]}"}; do
        [[ "${p}" == "$2" ]] && return 0
    done
    _scenario_add_list+=("$2")
}

track_pid() {
    [[ "${1:-}" =~ ^[0-9]+$ ]] || fail "track_pid: '${1:-}' is not a PID"
    _scenario_add _SCENARIO_TRACKED_PIDS "$1"
}

stop_tracked_pid() {
    local pid="${1:-}" timeout_s="${2:-10}"
    local step="${3:-tracked process ${pid} did not exit on SIGTERM}"
    [[ "${pid}" =~ ^[0-9]+$ ]] || fail "stop_tracked_pid: '${pid}' is not a PID"
    _scenario_check_timeout "${timeout_s}" "${step}"
    if _scenario_pid_ours "${pid}"; then
        kill -TERM "${pid}" 2>/dev/null || true
    fi
    _scenario_poll_until "${timeout_s}" _scenario_pid_not_ours "${pid}" \
        || fail "${step} (not within ${timeout_s}s)"
    _scenario_drop _SCENARIO_TRACKED_PIDS "${pid}"
}

on_exit() {
    declare -F -- "${1:-}" > /dev/null || fail "on_exit: '${1:-}' is not a function"
    _SCENARIO_EXIT_HOOKS+=("$1")
}
# Read-only observations before native processes are stopped. These cannot
# change the scenario verdict; their failures are diagnostic only.
on_before_cleanup() {
    declare -F -- "${1:-}" > /dev/null || fail "on_before_cleanup: not a function"
    _SCENARIO_BEFORE_CLEANUP_HOOKS+=("$1")
}
# Failure retention after closing assertions and exit hooks, before scratch
# deletion. Receives the final status, including failures found during cleanup.
on_failure() {
    declare -F -- "${1:-}" > /dev/null || fail "on_failure: not a function"
    _SCENARIO_FAILURE_HOOKS+=("$1")
}

on_before_start() {
    declare -F -- "${1:-}" > /dev/null || fail "on_before_start: '${1:-}' is not a function"
    _SCENARIO_BEFORE_START_HOOKS+=("$1")
}

# ---------------------------------------------------------------------------
# Cleanup
# ---------------------------------------------------------------------------

# Stop the daemon of one state dir, if its PID file names a live process
# that is still the scenario's: the CLI `stop` first (with --stop-bots once a
# live start ran), bounded, as a CSCB process (`_scenario_cscb_bounded`),
# then SIGKILL. Never fails.
_scenario_stop_dir() {
    local dir="$1" pid
    [[ -f "${dir}/server.pid" ]] || return 0
    pid="$(tr -d '[:space:]' < "${dir}/server.pid" 2>/dev/null || true)"
    [[ "${pid}" =~ ^[0-9]+$ ]] || return 0
    _scenario_pid_ours "${pid}" || return 0
    local args=(stop)
    [[ "${_SCENARIO_LIVE}" == 1 ]] && args+=(--stop-bots)
    local -x SLACK_STATE_DIR="${dir}"
    _scenario_cscb_bounded "${SCENARIO_STOP_CLI_S}" /dev/null stop "${SCENARIO_CLI}" "${args[@]}"
    _scenario_pid_ours "${pid}" && kill -KILL "${pid}" 2>/dev/null
    return 0
}

# The trap's stop of every recorded bot server still running and still the
# scenario's (a daemon a `cscb_run` left in a state dir no start ran in, for
# example): SIGTERM, then SIGKILL after 5 s. Never fails.
_scenario_stop_recorded_servers() {
    local lines=() line kind role pid st
    [[ -f "${_SCENARIO_REAL_CSCB_RECORD:-}" ]] || return 0
    mapfile -t lines < "${_SCENARIO_REAL_CSCB_RECORD}"
    for line in ${lines[@]+"${lines[@]}"}; do
        IFS=$'\t' read -r kind role pid st _ <<< "${line}"
        [[ "${kind}" == proc && "${role}" == server ]] || continue
        [[ "$(_scenario_proc_starttime "${pid}")" == "${st}" ]] || continue
        _scenario_pid_ours "${pid}" || continue
        kill -TERM "${pid}" 2> /dev/null
        _scenario_poll_until 5 _scenario_pid_gone "${pid}" \
            || { _scenario_pid_ours "${pid}" && kill -KILL "${pid}" 2> /dev/null; }
    done
    return 0
}

# The trap's closing enforcement (fmk mode). Prints the FAIL line (or, when
# the run already failed, an indented note) and returns 1 when the script
# exited 0 without every closing assertion having passed in its own shell, or
# when a closing assertion, run again over the logs after the trap stopped
# every server, now fails. <rc> is the run's status so far.
_scenario_closing_check() {
    local rc="$1" missing=() name out recheck_rc=0 line list all
    for name in "${SCENARIO_CLOSING_ASSERTIONS[@]}"; do
        _scenario_closing_passed "${name}" || missing+=("${name}")
    done
    if (( ${#missing[@]} > 0 )); then
        (( rc == 0 )) || return 0
        printf -v list '%s, ' "${missing[@]}"
        printf -v all '%s, ' "${SCENARIO_CLOSING_ASSERTIONS[@]}"
        echo "FAIL: ${TEST_NAME}: the script exited 0 without the closing assertions (${list%, }: not passed in its own shell); every fmk script ends with ${all%, }" >&2
        return 1
    fi
    out="$( (set -e; _scenario_closing_recheck) 2>&1 )" || recheck_rc=$?
    (( recheck_rc == 0 )) && return 0
    line="$(grep -m1 '^FAIL:' <<< "${out}" || true)"
    line="${line#"FAIL: ${TEST_NAME}: "}"
    # Indented, so no line of it can pass for the runner's FAIL line.
    grep -v '^FAIL:' <<< "${out}" | sed 's/^/  | /' >&2
    if (( rc == 0 )); then
        echo "FAIL: ${TEST_NAME}: after the closing assertions: ${line:-their re-check exited ${recheck_rc}}" >&2
    else
        echo "  | after the closing assertions, also: ${line:-their re-check exited ${recheck_rc}}" >&2
    fi
    return 1
}

# The closing assertions again, over the scenario's own logs and record.
_scenario_closing_recheck() {
    SCENARIO_TMUX_SHIM_LOG="${_SCENARIO_REAL_TMUX_SHIM_LOG}"
    SCENARIO_AD_SHIM_LOG="${_SCENARIO_REAL_AD_SHIM_LOG}"
    SCENARIO_CSCB_RECORD="${_SCENARIO_REAL_CSCB_RECORD}"
    local name
    for name in "${SCENARIO_CLOSING_ASSERTIONS[@]}"; do
        "${name}"
    done
}

# Print the PID of every live process of the real tmux binary that is still
# the scenario's own (fmk mode): its tmux server and any client left running.
_scenario_tmux_pids() {
    local proc proc_root="${1:-/proc}"
    local owned_pid owned_start owned_socket
    if [[ -r "${SCENARIO_ROOT}/harness-tmux" ]]; then
        IFS=$'\t' read -r owned_pid owned_start owned_socket < "${SCENARIO_ROOT}/harness-tmux"
        if [[ "${owned_pid}" =~ ^[1-9][0-9]*$ && "$(_scenario_proc_starttime "${owned_pid}" "${proc_root}")" == "${owned_start}" \
            && "${proc_root}/${owned_pid}/exe" -ef "${SCENARIO_REAL_TMUX}" ]]; then
            printf '%s\n' "${owned_pid}"
        fi
    fi
    for proc in "${proc_root}"/[0-9]*; do
        [[ "${proc}/exe" -ef "${SCENARIO_REAL_TMUX}" ]] || continue
        _scenario_pid_ours "${proc#/proc/}" && printf '%s\n' "${proc#/proc/}"
    done
    return 0
}

_scenario_tmux_gone() {
    [[ -z "$(_scenario_tmux_pids)" ]]
}

# Stop the scenario's tmux server (fmk mode), with the real tmux: a bounded
# kill-server on every tmux socket under SCENARIO_ROOT, then SIGKILL for any
# of the scenario's tmux processes still running (a server whose socket was
# moved or re-bound, say). True once none is left.
_scenario_stop_tmux() {
    local sock pid
    [[ -n "${SCENARIO_REAL_TMUX:-}" ]] || return 0
    if [[ -n "${SCENARIO_ROOT:-}" && -d "${SCENARIO_ROOT}" ]]; then
        while IFS= read -r -d '' sock; do
            timeout "${SCENARIO_TMUX_STOP_S}" "${SCENARIO_REAL_TMUX}" -S "${sock}" kill-server > /dev/null 2>&1
        done < <(find "${SCENARIO_ROOT}" -type s -path '*/tmux-[0-9]*/*' -print0 2> /dev/null)
    fi
    _scenario_poll_until "${SCENARIO_TMUX_STOP_S}" _scenario_tmux_gone && return 0
    for pid in $(_scenario_tmux_pids); do
        kill -KILL "${pid}" 2> /dev/null
    done
    _scenario_poll_until 5 _scenario_tmux_gone
}

_scenario_cleanup() {
    local rc=$? dir pid hook hook_rc
    set +e
    trap - EXIT
    for hook in ${_SCENARIO_BEFORE_CLEANUP_HOOKS[@]+"${_SCENARIO_BEFORE_CLEANUP_HOOKS[@]}"}; do
        ( "${hook}" )
    done
    if [[ "${SCENARIO_FMK}" == 1 ]]; then
        # The stops below run in `log` mode, whatever mode the script left.
        _scenario_tmux_shim_reset
        _scenario_cscb_after
    fi
    for dir in ${_SCENARIO_STATE_DIRS[@]+"${_SCENARIO_STATE_DIRS[@]}"}; do
        _scenario_stop_dir "${dir}"
    done
    for pid in ${_SCENARIO_SERVER_PIDS[@]+"${_SCENARIO_SERVER_PIDS[@]}"} \
               ${_SCENARIO_TRACKED_PIDS[@]+"${_SCENARIO_TRACKED_PIDS[@]}"}; do
        if _scenario_pid_ours "${pid}"; then
            kill -TERM "${pid}" 2>/dev/null
            _scenario_poll_until 5 _scenario_pid_gone "${pid}" \
                || { _scenario_pid_ours "${pid}" && kill -KILL "${pid}" 2>/dev/null; }
        fi
    done
    if [[ "${SCENARIO_FMK}" == 1 ]]; then
        _scenario_stop_recorded_servers
        _scenario_cscb_after
    fi
    if [[ "${SCENARIO_FMK}" == 1 ]] && ! _scenario_stop_tmux; then
        if [[ "${rc}" -eq 0 ]]; then
            echo "FAIL: ${TEST_NAME}: the scenario's tmux server outlived the trap's kill-server and SIGKILL" >&2
            rc=1
        else
            echo "  | the scenario's tmux server also outlived the trap's kill-server and SIGKILL" >&2
        fi
    fi
    if [[ "${SCENARIO_FMK}" == 1 ]] && ! _scenario_closing_check "${rc}"; then
        rc=1
    fi
    for hook in ${_SCENARIO_EXIT_HOOKS[@]+"${_SCENARIO_EXIT_HOOKS[@]}"}; do
        ( "${hook}" "${rc}" )
        hook_rc=$?
        if [[ "${hook_rc}" -ne 0 ]]; then
            if [[ "${rc}" -eq 0 ]]; then
                echo "FAIL: ${TEST_NAME}: exit hook ${hook} failed (exit ${hook_rc})" >&2
                rc=1
            else
                echo "  | exit hook ${hook} also failed (exit ${hook_rc})" >&2
            fi
        fi
    done
    if [[ "${rc}" -ne 0 ]]; then
        for hook in ${_SCENARIO_FAILURE_HOOKS[@]+"${_SCENARIO_FAILURE_HOOKS[@]}"}; do
            ( "${hook}" "${rc}" ) || echo 'recorded: failure retention unavailable' >&2
        done
        # The collector emits only bounded, masked logs. Hide startup/runtime
        # stderr too: collection failure must not leak raw diagnostics or change rc.
        if [[ "${SCENARIO_LOG_TAIL_LINES:-40}" != 0 && -n "${SCENARIO_ROOT:-}" && -d "${SCENARIO_ROOT}" ]]; then
            bun "${SCENARIO_FIXTURES:-}/failure-evidence.ts" "${SCENARIO_ROOT}" \
                "${_SCENARIO_REAL_AD_SHIM_LOG-${SCENARIO_AD_SHIM_LOG:-}}" "${SLACK_STATE_DIR:-}" \
                "${SCENARIO_AD_ROOT:-}" \
                ${_SCENARIO_STATE_DIRS[@]+"${_SCENARIO_STATE_DIRS[@]}"} >&2 2>/dev/null \
                || echo '  | [failure evidence incomplete: collector unavailable]' >&2
        fi
    fi
    if [[ -n "${SCENARIO_ROOT:-}" && -d "${SCENARIO_ROOT}" ]]; then
        rm -rf "${SCENARIO_ROOT}"
    fi
    exit "${rc}"
}

# ---------------------------------------------------------------------------
# Polling
# ---------------------------------------------------------------------------

_scenario_now_ms() {
    echo $(( $(date +%s%N) / 1000000 ))
}

# Run `<command> [<arg>...]` every SCENARIO_POLL_S until it succeeds (0) or
# <timeout-s> passes (1). The command runs once more at the deadline.
_scenario_poll_until() {
    local timeout_s="$1"; shift
    local deadline=$(( $(_scenario_now_ms) + timeout_s * 1000 ))
    while :; do
        if "$@"; then return 0; fi
        if (( $(_scenario_now_ms) >= deadline )); then
            "$@" && return 0
            return 1
        fi
        sleep "${SCENARIO_POLL_S}"
    done
}

_scenario_check_timeout() {
    [[ "$1" =~ ^[0-9]+$ ]] || fail "$2: timeout '$1' is not a whole number of seconds"
}

wait_until() {
    local timeout_s="$1" step="$2"; shift 2
    _scenario_check_timeout "${timeout_s}" "${step}"
    _scenario_poll_until "${timeout_s}" "$@" || fail "${step} (not within ${timeout_s}s)"
}

# ---------------------------------------------------------------------------
# Matchers
# ---------------------------------------------------------------------------

matcher() {
    local IFS="${SCENARIO_SEP}"
    printf '%s\n' "$*"
}

matcher_text() {
    printf '%s\n' "${1//${SCENARIO_SEP}/ … }"
}

# _scenario_scan <mode> <file> <matcher>: over the lines of <file> that hold
# every fragment of <matcher> in order, print by <mode>: `count` (how many;
# 0 when <file> is missing), `first` / `last` (the line number, empty when
# none) or `lastline` (the last such line's text). Byte-wise (LC_ALL=C), the
# fragments passed as operands, so no escape in them is interpreted.
_scenario_scan() {
    local mode="$1" file="$2" m="$3"
    if [[ ! -f "${file}" ]]; then
        [[ "${mode}" == count ]] && echo 0
        return 0
    fi
    LC_ALL=C awk '
        BEGIN {
            mode = ARGV[2]; n = split(ARGV[4], frags, ARGV[3])
            ARGV[2] = ""; ARGV[3] = ""; ARGV[4] = ""
            count = 0; first = ""; last = ""; lastline = ""
        }
        {
            rest = $0
            for (i = 1; i <= n; i++) {
                if (frags[i] == "") continue
                p = index(rest, frags[i])
                if (p == 0) next
                rest = substr(rest, p + length(frags[i]))
            }
            count++
            if (first == "") first = NR
            last = NR
            lastline = $0
        }
        END {
            if (mode == "count") print count
            else if (mode == "first") { if (first != "") print first }
            else if (mode == "last") { if (last != "") print last }
            else if (count > 0) print lastline
        }
    ' "${file}" "${mode}" "${SCENARIO_SEP}" "${m}"
}

count_in() {
    _scenario_scan count "$1" "$2"
}

count_log() {
    _scenario_scan count "${SLACK_STATE_DIR}/server.log" "$1"
}

first_log_line() {
    _scenario_scan first "${SLACK_STATE_DIR}/server.log" "$1"
}

last_log_line() {
    _scenario_scan last "${SLACK_STATE_DIR}/server.log" "$1"
}

expect_count() {
    local m="$1" want="$2" step="$3" n
    [[ "${want}" =~ ^[0-9]+$ ]] || fail "${step}: count '${want}' is not a whole number"
    n="$(count_log "${m}")"
    [[ "${n}" == "${want}" ]] \
        || fail "${step}: expected ${want} server.log line(s) matching '$(matcher_text "${m}")', found ${n}"
}

_scenario_log_has() {
    (( $(count_log "$1") > 0 ))
}

_scenario_log_count_at_least() {
    (( $(count_log "$1") >= $2 ))
}

wait_for_log() {
    local m="$1" timeout_s="$2"
    # shellcheck disable=SC2016 # the quotes are literal text in the step
    local step="${3:-server.log never showed '$(matcher_text "${m}")'}"
    _scenario_check_timeout "${timeout_s}" "${step}"
    _scenario_poll_until "${timeout_s}" _scenario_log_has "${m}" \
        || fail "${step} (not within ${timeout_s}s)"
}

wait_for_count() {
    local m="$1" min="$2" timeout_s="$3"
    # shellcheck disable=SC2016 # the quotes are literal text in the step
    local step="${4:-server.log never held ${min} line(s) matching '$(matcher_text "${m}")'}"
    [[ "${min}" =~ ^[0-9]+$ ]] || fail "${step}: count '${min}' is not a whole number"
    _scenario_check_timeout "${timeout_s}" "${step}"
    _scenario_poll_until "${timeout_s}" _scenario_log_count_at_least "${m}" "${min}" \
        || fail "${step} (not within ${timeout_s}s; found $(count_log "${m}"))"
}

# overrides_stem <line>: see the header.
overrides_stem() {
    local stem="${1%%:*}"
    [[ -n "$1" && "${stem}" == "[slack] "* ]] \
        || fail "setup: the printer's overrides line does not start with the [slack] prefix: '$1'"
    printf '%s\n' "${stem}"
}

# expect_one_overrides_line <step> <count-before> <wait-s>: see the header.
expect_one_overrides_line() {
    local step="$1" before="$2" wait_s="$3" last
    [[ -n "${OVERRIDES_STEM:-}" && -n "${OVERRIDES_LINE:-}" ]] \
        || fail "${step}: OVERRIDES_STEM and OVERRIDES_LINE are not set"
    wait_for_count "${OVERRIDES_STEM}" "$(( before + 1 ))" "${wait_s}" \
        "${step}: no TEST TIMER OVERRIDES ACTIVE line (the server read no test_timer_overrides block)"
    [[ "$(count_log "${OVERRIDES_STEM}")" == "$(( before + 1 ))" ]] \
        || fail "${step}: $(( $(count_log "${OVERRIDES_STEM}") - before )) TEST TIMER OVERRIDES ACTIVE lines, not exactly one"
    last="$(_scenario_scan lastline "${SLACK_STATE_DIR}/server.log" "${OVERRIDES_STEM}")"
    [[ "${last}" == *"${OVERRIDES_LINE}" ]] || {
        printf '  | got:  %s\n  | want: %s\n' "${last}" "${OVERRIDES_LINE}" >&2
        fail "${step}: the TEST TIMER OVERRIDES ACTIVE line is not the printer's line for the set in force (a stale config.json.last-applied?)"
    }
}

wait_for_file() {
    local path="$1" timeout_s="$2"
    local step="${3:-${path} never appeared}"
    _scenario_check_timeout "${timeout_s}" "${step}"
    _scenario_poll_until "${timeout_s}" test -e "${path}" \
        || fail "${step} (not within ${timeout_s}s)"
}

# ---------------------------------------------------------------------------
# Line builders
# ---------------------------------------------------------------------------

# src/persona-identity.ts renderPersonaRef: the JSON-quoted name and the key.
# Names here hold no `"` or `\`, so the JSON quoting is plain quotes.
persona_ref() {
    local name="$1" key
    [[ "${name}" != *[\"\\]* ]] || fail "persona_ref: '${name}' holds a quote or a backslash"
    key="$(persona_key "${name}")" || exit 1
    printf '"%s" (key=%s)\n' "${name}" "${key}"
}

persona_start_match() {
    local ref
    [[ "${1:-}" =~ ^[0-9]+$ ]] || fail "persona_start_match: index '${1:-}' is not a whole number"
    ref="$(persona_ref "$2")" || exit 1
    matcher "[slack] persona-start: personas[$1] ${ref}"
}

# session_connected_match <name>: the server's line for a persona's new MCP session.
session_connected_match() {
    local ref
    ref="$(persona_ref "$1")" || exit 1
    matcher "[slack] Session connected: persona ${ref}"
}

# The session barrier. session_barrier_mark <name>... records each persona's
# Session connected count before a server (re)start; session_barrier_wait
# <timeout-s> <step> then waits, under that one timeout, until every marked
# persona's count has risen, so no MCP request goes to a session the previous
# server held.
# Inside one server, where a persona can connect and then drop again before it
# recovers, a count can rise on a session that is already gone. There,
# session_barrier_mark --position <name>... records server.log's line count
# instead, and the wait passes for a persona only when its last Session
# connected line is after both the mark and its last MCP session dropped line.
session_barrier_mark() {
    declare -gA SESSION_BARRIER=()
    declare -g SESSION_BARRIER_MODE=count
    local name at
    if [[ "${1:-}" == --position ]]; then SESSION_BARRIER_MODE=position; shift; fi
    [[ "$#" -gt 0 ]] || fail 'session_barrier_mark: no persona named'
    if [[ "${SESSION_BARRIER_MODE}" == position ]]; then
        at=0
        [[ ! -f "${SLACK_STATE_DIR}/server.log" ]] || at="$(LC_ALL=C grep -c '' -- "${SLACK_STATE_DIR}/server.log" || true)"
        for name in "$@"; do SESSION_BARRIER["${name}"]="${at}"; done
        return 0
    fi
    for name in "$@"; do SESSION_BARRIER["${name}"]="$(count_log "$(session_connected_match "${name}")")"; done
}

_scenario_session_reconnected() {
    local name="$1" connected dropped ref
    if [[ "${SESSION_BARRIER_MODE:-count}" == count ]]; then
        [[ "$(count_log "$(session_connected_match "${name}")")" -gt "${SESSION_BARRIER[${name}]}" ]]
        return
    fi
    connected="$(last_log_line "$(session_connected_match "${name}")")"
    ref="$(persona_ref "${name}")" || exit 1
    dropped="$(last_log_line "$(matcher "[slack] persona ${ref}: MCP session dropped")")"
    [[ -n "${connected}" ]] && [[ "${connected}" -gt "${SESSION_BARRIER[${name}]}" ]] && [[ "${connected}" -gt "${dropped:-0}" ]]
}

_scenario_sessions_reconnected() {
    local name
    for name in "${!SESSION_BARRIER[@]}"; do _scenario_session_reconnected "${name}" || return 1; done
}

session_barrier_wait() {
    local timeout_s="$1" step="$2" name waiting=''
    [[ -n "${SESSION_BARRIER[*]:-}" ]] || fail "${step}: session_barrier_mark was not run"
    _scenario_check_timeout "${timeout_s}" "${step}"
    _scenario_poll_until "${timeout_s}" _scenario_sessions_reconnected && return 0
    for name in "${!SESSION_BARRIER[@]}"; do _scenario_session_reconnected "${name}" || waiting+=" ${name}"; done
    if [[ "${SESSION_BARRIER_MODE:-count}" == position ]]; then
        fail "${step} (not within ${timeout_s}s; no session after the mark and the last drop for:${waiting})"
    fi
    fail "${step} (not within ${timeout_s}s; no new session for:${waiting})"
}

skip_match() {
    local ref
    ref="$(persona_ref "$1")" || exit 1
    if [[ -n "${2:-}" ]]; then
        matcher "[slack] dry-run: skipping spawn for ${ref}" " cwd=$2"
    else
        matcher "[slack] dry-run: skipping spawn for ${ref}"
    fi
}

completion_match() {
    [[ "${1:-}" =~ ^[0-9]+$ ]] || fail "completion_match: persona count '${1:-}' is not a whole number"
    matcher "[slack] startupSessionManager: complete — $1 persona(s):"
}

expect_completion() {
    local n="$1" step="$2" m line part
    shift 2
    m="$(completion_match "${n}")" || exit 1
    line="$(_scenario_scan lastline "${SLACK_STATE_DIR}/server.log" "${m}")"
    [[ -n "${line}" ]] || fail "${step}: server.log has no line matching '$(matcher_text "${m}")'"
    # Each part is one whole "<n> <what>" field of the line, so a count
    # added to the line later does not break a scenario.
    for part in "$@"; do
        case "${line}" in
            *[:,]" ${part},"* | *[:,]" ${part}") ;;
            *) fail "${step}: completion line lacks '${part}': ${line#*\] }" ;;
        esac
    done
}

counts() {
    local added=0 removed=0 destructive=0 in_place=0 credentials=0 settings=0 spec field value
    for spec in "$@"; do
        field="${spec%%=*}"
        value="${spec#*=}"
        [[ "${spec}" == *=* && "${value}" =~ ^[0-9]+$ ]] \
            || fail "counts: '${spec}' is not <field>=<whole number>"
        case "${field}" in
            added) added="${value}" ;;
            removed) removed="${value}" ;;
            destructive) destructive="${value}" ;;
            in_place) in_place="${value}" ;;
            credentials) credentials="${value}" ;;
            settings) settings="${value}" ;;
            *) fail "counts: unknown field '${field}'" ;;
        esac
    done
    printf 'personas: %s added, %s removed, %s destructively modified, %s modified in place, %s with changed credentials; server-wide settings: %s changed\n' \
        "${added}" "${removed}" "${destructive}" "${in_place}" "${credentials}" "${settings}"
}

preview_header_match() {
    local c
    c="$(counts "$@")" || exit 1
    matcher '[slack] reload-preview: ' "${c}"
}

applied_match() {
    local c
    c="$(counts "$@")" || exit 1
    matcher '[slack] reload-applied:' "(${c})" "\"${SLACK_STATE_DIR}/config.json.last-applied\""
}

destructive_match() {
    local ref
    [[ -n "${2:-}" ]] || fail "destructive_match: no setting given"
    ref="$(persona_ref "$1")" || exit 1
    matcher "DESTRUCTIVE: persona ${ref}" " $2 changed"
}

# ---------------------------------------------------------------------------
# Reload files
# ---------------------------------------------------------------------------

pending_has_line() {
    (( $(count_in "${SLACK_STATE_DIR}/config.json.pending" "$1") > 0 ))
}

check_pending_layout() {
    local step="$1" pending="${SLACK_STATE_DIR}/config.json.pending" c
    shift
    [[ -f "${pending}" ]] || fail "${step}: ${pending} is missing"
    [[ "$(sed -n '1p' "${pending}")" == "${PENDING_HEADER}" ]] \
        || fail "${step}: pending file line 1 is not the server's header"
    [[ "$(sed -n '2p' "${pending}")" =~ ^fingerprint:\ sha256:[0-9a-f]{64}$ ]] \
        || fail "${step}: pending file line 2 is not 'fingerprint: sha256:<64 hex>'"
    if (( $# > 0 )); then
        c="$(counts "$@")" || exit 1
        pending_has_line "${c}" || fail "${step}: pending file lacks the counts '${c}'"
    fi
}

# One poll of hold_not_applied (0 while nothing is applied): the record
# keeps its applied facts and pending intent when review metadata changes; the reload-applied
# count is unchanged, and the extra command, if any, holds.
_scenario_hold_ok() {
    local record="$1" snapshot="$2" applied="$3"; shift 3
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedAuthorityPreserved "${SLACK_STATE_DIR}/config.json" "${snapshot}" "${record}" || {
        _SCENARIO_HOLD_WHY="config.json.last-applied application or intent changed"; return 1; }
    (( $(count_log '[slack] reload-applied:') == applied )) || {
        _SCENARIO_HOLD_WHY="a reload-applied line was logged"; return 1; }
    if (( $# > 0 )) && ! "$@"; then
        _SCENARIO_HOLD_WHY="'$*' stopped holding"; return 1
    fi
    return 0
}

hold_not_applied() {
    local hold_s="$1" step="$2"; shift 2
    local record="${SLACK_STATE_DIR}/config.json.last-applied"
    local pending="${SLACK_STATE_DIR}/config.json.pending"
    local snapshot="${SCENARIO_ROOT}/hold.last-applied" applied deadline
    _scenario_check_timeout "${hold_s}" "${step}"
    [[ -f "${record}" ]] || fail "${step}: ${record} is missing at the start of the hold"
    cp -- "${record}" "${snapshot}" || fail "${step}: could not snapshot ${record}"
    applied="$(count_log '[slack] reload-applied:')"
    _SCENARIO_HOLD_WHY=""
    deadline=$(( $(_scenario_now_ms) + hold_s * 1000 ))
    while (( $(_scenario_now_ms) < deadline )); do
        _scenario_hold_ok "${record}" "${snapshot}" "${applied}" "$@" \
            || fail "${step}: ${_SCENARIO_HOLD_WHY} before a confirmation"
        sleep "${SCENARIO_POLL_S}"
    done
    _scenario_hold_ok "${record}" "${snapshot}" "${applied}" "$@" \
        || fail "${step}: ${_SCENARIO_HOLD_WHY} before a confirmation"
    [[ -e "${pending}" ]] || fail "${step}: config.json.pending vanished before a confirmation"
}

# ---------------------------------------------------------------------------
# Processes
# ---------------------------------------------------------------------------

server_pid() {
    local file="${SLACK_STATE_DIR}/server.pid"
    [[ -f "${file}" ]] || return 0
    # The file can vanish under a stop between the test and the read.
    tr -d '[:space:]' < "${file}" 2> /dev/null || true
    echo
}

_scenario_pid_file_live() {
    local pid
    pid="$(server_pid)"
    [[ -n "${pid}" ]] && pid_alive "${pid}"
}

_scenario_register_state_dir() {
    local dir
    for dir in ${_SCENARIO_STATE_DIRS[@]+"${_SCENARIO_STATE_DIRS[@]}"}; do
        [[ "${dir}" == "$1" ]] && return 0
    done
    _SCENARIO_STATE_DIRS+=("$1")
}

_scenario_harness_tmux() {
    require_ci_image _scenario_harness_tmux
    require_scenario_home _scenario_harness_tmux
    _scenario_tmux_check _scenario_harness_tmux
    local out pid socket group st
    out="$("${SCENARIO_REAL_TMUX}" start-server \; set-option -s exit-empty off \; display-message -p '#{pid} #{socket_path}')" \
        || fail 'cannot bootstrap the harness tmux server'
    read -r pid socket <<< "${out}"
    [[ "${pid}" =~ ^[1-9][0-9]*$ && "${socket}" == "${TMUX_TMPDIR}"/* && -S "${socket}" ]] \
        || fail 'invalid harness tmux server identity'
    # Test 78 also holds its own server across an empty interval. Burst
    # placement still applies unconditionally on the broker path.
    if [[ "${1:-}" != --private || -p /run/cscb-burst-driver-server/requests ]]; then
        read -r group < "/proc/${pid}/cgroup" || fail 'cannot read harness tmux placement'
        [[ "${group}" == 0::/shard/harness ]] || fail 'tmux server is not harness-born'
    fi
    st="$(_scenario_proc_starttime "${pid}")"
    [[ "${st}" =~ ^[0-9]+$ ]] || fail 'cannot read harness tmux start identity'
    printf '%s\t%s\t%s\n' "${pid}" "${st}" "${socket}" > "${SCENARIO_ROOT}/harness-tmux"
}

# Birth identities for mandatory placement evidence in burst-driver shards.
_scenario_placement_identity() {
    [[ -p /run/cscb-burst-driver-server/requests ]] || return 0
    local role="$1" pid="$2" st
    [[ "${role}" == server || "${role}" == slack || "${role}" == clients ]] || fail 'invalid placement role'
    [[ "${pid}" =~ ^[1-9][0-9]*$ ]] || fail 'invalid placement PID'
    st="$(_scenario_proc_starttime "${pid}")"
    [[ "${st}" =~ ^[0-9]+$ ]] || fail 'unavailable placement identity'
    if [[ "${role}" == clients ]]; then
        printf '%s\t%s\n' "${pid}" "${st}" >> "${SCENARIO_ROOT}/harness-${role}"
    else
        printf '%s\t%s\n' "${pid}" "${st}" > "${SCENARIO_ROOT}/harness-${role}"
    fi
}

run_start() {
    local live=0
    case "${1:-}" in
        --live) live=1 ;;
        "") ;;
        *) fail "run_start: unknown option '$1'" ;;
    esac
    [[ "${SLACK_STATE_DIR}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "run_start: SLACK_STATE_DIR ${SLACK_STATE_DIR} is not under ${SCENARIO_ROOT}"
    local hook
    for hook in ${_SCENARIO_BEFORE_START_HOOKS[@]+"${_SCENARIO_BEFORE_START_HOOKS[@]}"}; do
        "${hook}" || fail "run_start: evidence hook ${hook} failed"
    done
    _SCENARIO_START_COUNT=$(( _SCENARIO_START_COUNT + 1 ))
    START_OUT="${SCENARIO_ROOT}/start.${_SCENARIO_START_COUNT}.out"
    # Registered before the start: a start that reports failure may still
    # leave a daemon behind, and the trap stops it.
    _scenario_register_state_dir "${SLACK_STATE_DIR}"
    local env_args=(-u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u CSCB_PERSONA -u SLACK_DRY_RUN)
    # b.c13's boundary leg injects fake env values AFTER the ordinary unsets.
    # An unset array leaves every other scenario's start unchanged.
    env_args+=( ${SCENARIO_START_ENV[@]+"${SCENARIO_START_ENV[@]}"} )
    if [[ "${live}" == 1 ]]; then
        _SCENARIO_LIVE=1
    else
        env_args+=(SLACK_DRY_RUN=1)
    fi
    if [[ -p /run/cscb-burst-driver-server/requests ]]; then
        _scenario_harness_tmux
    fi
    set +e
    if [[ -p /run/cscb-burst-driver-server/requests ]]; then
        timeout -k 10 "${SCENARIO_START_CLI_S}" env "${env_args[@]}" bash "${SCENARIO_FIXTURES}/server-start.sh" start > "${START_OUT}" 2>&1
    else
        (cd "${SCENARIO_REPO}" && _scenario_cscb_exec start env "${env_args[@]}" "${SCENARIO_CLI}" start) > "${START_OUT}" 2>&1
    fi
    START_RC=$?
    set -e
    local pid
    pid="$(server_pid)"
    if [[ -n "${pid}" ]]; then
        _scenario_add _SCENARIO_SERVER_PIDS "${pid}"
        _scenario_placement_identity server "${pid}"
    fi
    _scenario_cscb_after || fail "run_start: could not update the CSCB process record"
    return 0
}

start_server() {
    run_start "$@"
    if [[ "${START_RC}" -ne 0 ]]; then
        cat "${START_OUT}" >&2
        if [[ "${START_RC}" -eq 124 || "${START_RC}" -eq 137 ]]; then
            fail "start in ${SLACK_STATE_DIR} did not finish within ${SCENARIO_START_CLI_S}s"
        fi
        fail "start in ${SLACK_STATE_DIR} exited ${START_RC}"
    fi
    # `start` returns once the daemon wrote its PID file (it is then
    # listening), or after 30 s with the daemon still starting.
    _scenario_poll_until 30 _scenario_pid_file_live || {
        cat "${START_OUT}" >&2
        fail "no live daemon in ${SLACK_STATE_DIR}/server.pid after start"
    }
    SERVER_PID="$(server_pid)"
    _scenario_add _SCENARIO_SERVER_PIDS "${SERVER_PID}"
    # The trap signals only the scenario's own processes: a daemon it could
    # not recognise would outlive the script.
    _scenario_pid_ours "${SERVER_PID}" \
        || fail "daemon PID ${SERVER_PID} does not carry this scenario's SCENARIO_ROOT"
    _scenario_cscb_after || fail "start_server: could not update the CSCB process record"
}

stop_server() {
    local args=(stop) rc
    case "${1:-}" in
        --stop-bots) args+=(--stop-bots) ;;
        "") ;;
        *) fail "stop_server: unknown option '$1'" ;;
    esac
    [[ "${SLACK_STATE_DIR}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "stop_server: SLACK_STATE_DIR ${SLACK_STATE_DIR} is not under ${SCENARIO_ROOT}"
    local pid
    STOP_OUT="${SCENARIO_ROOT}/stop.out"
    pid="$(server_pid)"
    [[ -n "${pid}" ]] || fail "stop: no server.pid in ${SLACK_STATE_DIR}"
    _scenario_cscb_after || fail "stop_server: could not update the CSCB process record"
    _scenario_cscb_bounded "${SCENARIO_STOP_CLI_S}" "${STOP_OUT}" stop "${SCENARIO_CLI}" "${args[@]}"
    rc="${_SCENARIO_BOUNDED_RC}"
    if [[ "${rc}" -ne 0 ]]; then
        cat "${STOP_OUT}" >&2
        if [[ "${rc}" -eq 124 ]]; then
            fail "${args[*]} in ${SLACK_STATE_DIR} did not finish within ${SCENARIO_STOP_CLI_S}s"
        fi
        fail "${args[*]} in ${SLACK_STATE_DIR} exited ${rc}"
    fi
    _scenario_poll_until "${SCENARIO_STOP_WAIT_S}" _scenario_pid_gone "${pid}" \
        || fail "server PID ${pid} still running ${SCENARIO_STOP_WAIT_S}s after ${args[*]}"
    # Gone: the trap must never signal this PID, which the system may reuse.
    # The CSCB process record keeps it, with the time it was seen gone.
    _scenario_drop _SCENARIO_SERVER_PIDS "${pid}"
    _scenario_cscb_after || fail "stop_server: could not update the CSCB process record"
}

# ---------------------------------------------------------------------------
# CSCB processes: the tmux shim on their PATH, and their record (fmk mode)
# ---------------------------------------------------------------------------

# Print the start time of <pid> (field 22 of /proc/<pid>/stat, clock ticks
# since boot; it survives exec and differs for any later process given the
# same PID); nothing when there is no such process.
_scenario_proc_starttime() {
    local stat rest fields=()
    { read -r stat < "${2:-/proc}/$1/stat"; } 2> /dev/null || return 0
    # The fields after the parenthesised command name start at field 3.
    rest="${stat##*) }"
    read -r -a fields <<< "${rest}"
    [[ "${fields[19]:-}" =~ ^[0-9]+$ ]] && printf '%s\n' "${fields[19]}"
    return 0
}

# Print the wall-clock time a process with start time <ticks> started, in
# the log lines' layout (seconds, six decimals), rounded down: /proc/stat's
# btime is whole seconds, so this is never later than the true start.
_scenario_start_epoch() {
    local us=$(( _SCENARIO_BTIME * 1000000 + $1 * 1000000 / _SCENARIO_CLK_TCK ))
    printf '%d.%06d\n' $(( us / 1000000 )) $(( us % 1000000 ))
}

# Append one line to the CSCB process record, under its lock.
_scenario_record_append() {
    { flock -x 9 && printf '%s\n' "$1" >&9; } 9>> "${_SCENARIO_REAL_CSCB_RECORD}"
}

# _scenario_record_proc <role> <pid> <starttime> <from> [<word>...]: record
# one CSCB process.
_scenario_record_proc() {
    local role="$1" pid="$2" st="$3" from="$4" words="" line
    shift 4
    if (( $# > 0 )); then
        printf -v words '%q ' "$@"
        words="${words% }"
    fi
    printf -v line 'proc\t%s\t%s\t%s\t%s\t%s' "${role}" "${pid}" "${st}" "${from}" "${words}"
    _scenario_record_append "${line}"
}

# True when the record holds a <role> entry for <pid> with <starttime>.
_scenario_record_has() {
    local needle
    printf -v needle 'proc\t%s\t%s\t%s\t' "$1" "$2" "$3"
    grep -qF -- "${needle}" "${_SCENARIO_REAL_CSCB_RECORD}" 2> /dev/null
}

# _scenario_cscb_exec <role> <command> [<arg>...]: become a CSCB process. Run
# only in a subshell of its own, `( _scenario_cscb_exec … )`, which it
# replaces: in fmk mode it records the subshell (its PID, start time, and the
# time now) under <role>, puts the tmux shim's bin directory first on PATH
# and execs <command>, which keeps that PID; in shared mode it only execs.
# <command> must be a program (not a function), and is itself the CSCB
# process: run it directly, or through `env`, which execs it in turn.
_scenario_cscb_exec() {
    local role="$1"
    shift
    if [[ "${SCENARIO_FMK}" == 1 ]]; then
        local me="${BASHPID}" st
        st="$(_scenario_proc_starttime "${me}")"
        if ! _scenario_record_proc "${role}" "${me}" "${st:--}" "${EPOCHREALTIME/,/.}" "$@"; then
            echo "FAIL: ${TEST_NAME}: could not record the ${role} run in ${_SCENARIO_REAL_CSCB_RECORD}; it did not run" >&2
            exit 70
        fi
        PATH="${SCENARIO_TMUX_SHIM_BIN}:${PATH}"
        export PATH
    fi
    exec "$@"
}

# Record every bot server a state dir's server.pid names (the registered
# dirs and SLACK_STATE_DIR) that is live, still the scenario's and not yet
# recorded, as role `server`, from its own start time. False when the record
# cannot be written.
_scenario_note_servers() {
    [[ "${SCENARIO_FMK}" == 1 && -n "${_SCENARIO_REAL_CSCB_RECORD:-}" ]] || return 0
    local dirs=(${_SCENARIO_STATE_DIRS[@]+"${_SCENARIO_STATE_DIRS[@]}"}) dir pid st line argv=()
    [[ -n "${SLACK_STATE_DIR:-}" ]] && dirs+=("${SLACK_STATE_DIR}")
    for dir in ${dirs[@]+"${dirs[@]}"}; do
        [[ -f "${dir}/server.pid" ]] || continue
        pid="$(tr -d '[:space:]' < "${dir}/server.pid" 2> /dev/null || true)"
        [[ "${pid}" =~ ^[0-9]+$ ]] || continue
        _scenario_pid_ours "${pid}" || continue
        st="$(_scenario_proc_starttime "${pid}")"
        [[ -n "${st}" ]] || continue
        _scenario_record_has server "${pid}" "${st}" && continue
        argv=()
        mapfile -d '' -t argv 2> /dev/null < "/proc/${pid}/cmdline" || true
        _scenario_record_proc server "${pid}" "${st}" "$(_scenario_start_epoch "${st}")" \
            ${argv[@]+"${argv[@]}"} || return 1
        # Bind passive server-log evidence to this exact server lifetime.
        printf -v line 'state\t%s\t%s\t%s' "${pid}" "${st}" "${dir}"
        _scenario_record_append "${line}" || return 1
    done
    return 0
}

# For every recorded process with no `gone` entry that is no longer running
# as the same process (gone, or its PID now another process's), append one
# with the time now. False when the record cannot be written.
_scenario_record_sweep() {
    [[ "${SCENARIO_FMK}" == 1 && -f "${_SCENARIO_REAL_CSCB_RECORD:-}" ]] || return 0
    local lines=() line kind a b c key pid st
    local -A open=() gone=()
    mapfile -t lines < "${_SCENARIO_REAL_CSCB_RECORD}"
    for line in ${lines[@]+"${lines[@]}"}; do
        IFS=$'\t' read -r kind a b c _ <<< "${line}"
        case "${kind}" in
            proc) open["${b}:${c}"]=1 ;;
            gone) gone["${a}:${b}"]=1 ;;
        esac
    done
    for key in "${!open[@]}"; do
        [[ -z "${gone[${key}]:-}" ]] || continue
        pid="${key%%:*}"
        st="${key#*:}"
        if [[ "${st}" == - || "$(_scenario_proc_starttime "${pid}")" != "${st}" ]]; then
            printf -v line 'gone\t%s\t%s\t%s' "${pid}" "${st}" "${EPOCHREALTIME/,/.}"
            _scenario_record_append "${line}" || return 1
        fi
    done
    return 0
}

# After any CSCB run, and before any read of the record: note new bot
# servers, then close the entries of processes that ended.
_scenario_cscb_after() {
    _scenario_note_servers && _scenario_record_sweep
}

# _scenario_cscb_bounded <timeout-s> <out-file> <role> <command> [<arg>...]:
# run <command> as a CSCB process (`_scenario_cscb_exec`), standard input
# from /dev/null and output to <out-file>; SIGTERM it after <timeout-s>, and
# SIGKILL 5 s later. Sets _SCENARIO_BOUNDED_RC (124 when it timed out, as
# `timeout` does). In shared mode it runs `timeout <timeout-s> <command>`, as
# the helpers always did. In fmk mode _SCENARIO_BOUNDED_TIMED_OUT distinguishes
# the watchdog from a program that itself exits 124. Never fails.
_scenario_cscb_bounded() {
    local timeout_s="$1" out="$2" role="$3" pid
    shift 3
    _SCENARIO_BOUNDED_RC=0
    if [[ "${SCENARIO_FMK}" != 1 ]]; then
        timeout "${timeout_s}" "$@" > "${out}" 2>&1 || _SCENARIO_BOUNDED_RC=$?
        return 0
    fi
    _SCENARIO_BOUNDED_TIMED_OUT=false
    # `timeout` would itself be the process the record holds, not the CSCB
    # command, so the bound is kept here.
    ( _scenario_cscb_exec "${role}" "$@" ) < /dev/null > "${out}" 2>&1 &
    pid=$!
    if _scenario_poll_until "${timeout_s}" _scenario_pid_gone "${pid}"; then
        wait "${pid}" || _SCENARIO_BOUNDED_RC=$?
    else
        _SCENARIO_BOUNDED_TIMED_OUT=true
        kill -TERM "${pid}" 2> /dev/null || true
        _scenario_poll_until 5 _scenario_pid_gone "${pid}" || kill -KILL "${pid}" 2> /dev/null || true
        wait "${pid}" 2> /dev/null || true
        _SCENARIO_BOUNDED_RC=124
    fi
    return 0
}

cscb_run() {
    (( $# > 0 )) || fail "cscb_run: no command given"
    local rc=0
    # The trap stops a daemon the command leaves in this state dir.
    if [[ -n "${SLACK_STATE_DIR:-}" && "${SLACK_STATE_DIR}" == "${SCENARIO_ROOT}"/* ]]; then
        _scenario_register_state_dir "${SLACK_STATE_DIR}"
    fi
    ( _scenario_cscb_exec run "$@" ) || rc=$?
    _scenario_cscb_after || fail "cscb_run: could not update the CSCB process record"
    return "${rc}"
}

tmux_shim_mode() {
    local mode="${1:-}" delay="${2:-}" m known=0
    local t text
    [[ "${SCENARIO_FMK}" == 1 ]] || fail "tmux_shim_mode: the tmux shim is for fmk scripts only"
    if [[ "${mode}" == slow-create && "${3:-}" == --targets ]]; then
        (( $# == 4 )) && [[ -n "$4" && "$4" != *[[:cntrl:]]* \
            && "${delay}" =~ ^[0-9]+([.][0-9]+)?$ ]] || fail 'tmux_shim_mode: invalid private slow-create target'
        # Publish mode, delay and exact new-session target as one version.
        printf 'slow-create %s\n%s\n' "${delay}" "$4" | write_file "${SCENARIO_TMUX_SHIM_MODE_FILE}"
        return 0
    fi
    # fail-kill's target list (a harness addition): `fail-kill --targets <target>...`, one target per line after
    # the mode line.
    if [[ "${delay}" == --targets ]]; then
        [[ "${mode}" == fail-kill ]] || fail "tmux_shim_mode: only fail-kill takes --targets"
        (( $# > 2 )) || fail "tmux_shim_mode: --targets names no target"
        shift 2
        text="${mode}"
        for t in "$@"; do
            [[ -n "${t}" && "${t}" != *[[:cntrl:]]* ]] \
                || fail "tmux_shim_mode: target '${t}' is empty or holds a control character"
            text+=$'\n'"${t}"
        done
        write_file "${SCENARIO_TMUX_SHIM_MODE_FILE}" <<< "${text}"
        return 0
    fi
    for m in "${SCENARIO_TMUX_SHIM_MODES[@]}"; do
        [[ "${m}" == "${mode}" ]] && known=1
    done
    (( known )) || fail "tmux_shim_mode: unknown mode '${mode}' (${SCENARIO_TMUX_SHIM_MODES[*]})"
    if [[ -n "${delay}" ]]; then
        [[ "${mode}" == slow-create || "${mode}" == wedge ]] \
            || fail "tmux_shim_mode: mode ${mode} takes no delay"
        [[ "${delay}" =~ ^[0-9]+(\.[0-9]+)?$ ]] \
            || fail "tmux_shim_mode: delay '${delay}' is not a number of seconds"
    fi
    write_file "${SCENARIO_TMUX_SHIM_MODE_FILE}" <<< "${mode}${delay:+ ${delay}}"
}

# The trap's reset of the tmux shim to `log`. Never fails.
_scenario_tmux_shim_reset() {
    local file="${SCENARIO_TMUX_SHIM_MODE_FILE:-}"
    [[ -n "${file}" && -d "${file%/*}" ]] || return 0
    { printf 'log\n' > "${file}.trap" && mv -f -- "${file}.trap" "${file}"; } 2> /dev/null
    return 0
}

# ---------------------------------------------------------------------------
# State dirs, ports, files
# ---------------------------------------------------------------------------

new_state_dir() {
    _SCENARIO_STATE_COUNT=$(( _SCENARIO_STATE_COUNT + 1 ))
    local dir="${SCENARIO_ROOT}/state-${1:-${_SCENARIO_STATE_COUNT}}"
    [[ ! -e "${dir}" ]] || fail "new_state_dir: ${dir} already exists"
    mkdir -p "${dir}" || fail "new_state_dir: could not create ${dir}"
    export SLACK_STATE_DIR="${dir}"
}

# A different canonical state path is a different CSCB server. Use this for
# a same-server restart that needs fresh last-applied/config/log files while
# its AD rows survive. The old life stays available to failure evidence and
# log dumps; the next start registers the recreated path as usual.
reset_state_dir() {
    require_ci_image reset_state_dir
    require_scenario_home reset_state_dir
    require_scenario_state reset_state_dir
    local label="${1:-}" archive
    [[ -n "${label}" && "${label}" != *[!a-zA-Z0-9_-]* ]] \
        || fail 'reset_state_dir: invalid archive label'
    [[ ! -L "${SLACK_STATE_DIR}" ]] || fail 'reset_state_dir: state directory is a symlink'
    [[ -z "$(server_pid)" ]] || fail 'reset_state_dir: stop the server first'
    archive="${SCENARIO_ROOT}/state-before-${label}"
    [[ ! -e "${archive}" && ! -L "${archive}" ]] || fail "reset_state_dir: ${archive} already exists"
    mv -- "${SLACK_STATE_DIR}" "${archive}" || fail 'reset_state_dir: could not archive state'
    _scenario_register_state_dir "${archive}"
    mkdir -- "${SLACK_STATE_DIR}" || fail 'reset_state_dir: could not recreate state'
}

free_port() {
    python3 - << 'EOF' || fail "free_port: no free port found in 20000-29999"
import random, socket, sys
# Outside the ephemeral range, so an outgoing connection can't take it later.
for port in random.sample(range(20000, 30000), 200):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind(("127.0.0.1", port))
    except OSError:
        continue
    finally:
        s.close()
    print(port)
    sys.exit(0)
sys.exit(1)
EOF
}

make_workdir() {
    local dir="${SCENARIO_ROOT}/work/$1"
    mkdir -p "${dir}" || fail "make_workdir: could not create ${dir}"
    git -C "${dir}" init -q || fail "make_workdir: git init failed in ${dir}"
    printf '%s\n' "${dir}"
}

write_file() {
    local path="$1" mode="${2:-}"
    local tmp
    tmp="$(mktemp "$(dirname "${path}")/.scenario-write.XXXXXX")" \
        || fail "write_file: could not create a temp file beside ${path}"
    cat > "${tmp}" || fail "write_file: could not write ${path}"
    if [[ -n "${mode}" ]]; then
        chmod "${mode}" "${tmp}" || fail "write_file: chmod ${mode} failed for ${path}"
    fi
    # One rename, so a reload tick never reads a half-written file.
    mv -f "${tmp}" "${path}" || fail "write_file: could not rename into ${path}"
}

write_config() {
    write_file "${SLACK_STATE_DIR}/config.json"
}

# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------

interject_status() {
    local persona="$1" port="${2:-${SCENARIO_PORT}}" out="${3:-/dev/null}" body
    body="$(python3 -c 'import json, sys; print(json.dumps({"persona": sys.argv[1], "message": sys.argv[2]}))' \
        "${persona}" "${TEST_NAME} interject")"
    curl -s --max-time 10 -o "${out}" -w '%{http_code}' -X POST \
        -H 'Content-Type: application/json' -d "${body}" \
        "http://127.0.0.1:${port}/interject" || true
}

expect_interject() {
    local persona="$1" want="$2" step="$3" fragment="${4:-}" port="${5:-${SCENARIO_PORT}}"
    local out="${SCENARIO_ROOT}/interject.out" code
    rm -f -- "${out}"
    code="$(interject_status "${persona}" "${port}" "${out}")"
    [[ "${code}" == "${want}" ]] \
        || fail "${step}: /interject for ${persona} returned ${code}, expected ${want}"
    if [[ -n "${fragment}" ]] && ! grep -qF -- "${fragment}" "${out}" 2>/dev/null; then
        fail "${step}: /interject for ${persona} answered ${code} without '${fragment}'"
    fi
}

port_listening() {
    local code
    code="$(curl -s --max-time 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$1/" || true)"
    [[ -n "${code}" && "${code}" != "000" ]]
}

port_closed() {
    ! port_listening "$1"
}

# ---------------------------------------------------------------------------
# Personas and tokens
# ---------------------------------------------------------------------------

# The key rule of src/persona-identity.ts personaKey, written
# out independently so the scenarios check the server against the rule, not
# against its own code. ASCII names only.
persona_key() {
    local name="$1" stem suffix
    if [[ "${name}" == *$'\n'* ]] || LC_ALL=C grep -q '[^ -~]' <<< "${name}"; then
        fail "persona_key: '${name}' is not printable ASCII"
    fi
    if [[ "${name}" =~ ^[a-z0-9_]{1,40}$ ]]; then
        printf '%s\n' "${name}"
        return 0
    fi
    suffix="$(printf '%s' "${name}" | sha256sum | cut -c1-8)"
    stem="$(printf '%s' "${name}" | LC_ALL=C tr '[:upper:]' '[:lower:]' \
        | LC_ALL=C sed -E 's/[^a-z0-9_]+/_/g; s/^_+//; s/_+$//')"
    stem="${stem:0:40}"
    if [[ -z "${stem}" ]]; then
        printf '%s\n' "${suffix}"
    else
        printf '%s_%s\n' "${stem}" "${suffix}"
    fi
}

# A fake token of a real token's shape: the prefix, a dash, the digit 1, the
# marker SCENARIOFAKE, then a dash and <label>. The prefix and the dash are
# joined only at runtime, so this file holds no token-like literal.
fake_token() {
    local prefix
    case "$1" in
        bot) prefix='xoxb' ;;
        app) prefix='xapp' ;;
        *) fail "fake_token: kind must be bot or app, not '$1'" ;;
    esac
    [[ "${2:-}" =~ ^[A-Za-z0-9]+$ ]] || fail "fake_token: label must be letters and digits"
    printf '%s-1SCENARIOFAKE-%s\n' "${prefix}" "$2"
}

# tests/test-helpers/credentials.ts TOKEN_LIKE, as an ERE (no look-behind):
# a Slack prefix not glued to a preceding letter or digit, a dash, then a
# letter or digit. Prints the count only, never the matched text. A missing
# file counts 0.
count_token_like() {
    local file total=0 n
    for file in "$@"; do
        [[ -f "${file}" ]] || continue
        n="$({ grep -oE '(^|[^A-Za-z0-9])(xox[a-z]|xapp)-[A-Za-z0-9]' "${file}" || true; } | wc -l)"
        total=$(( total + n ))
    done
    echo "${total}"
}

# ---------------------------------------------------------------------------
# agent-director install, shim and harness calls (fmk mode)
# ---------------------------------------------------------------------------

# True when <file> carries the shim's marker line.
_scenario_is_shim() {
    grep -qxF -- "${SCENARIO_AD_SHIM_MARKER}" "$1" 2> /dev/null
}

# _scenario_place <src> <dest> <step>: copy <src> beside <dest>, make it
# 0755 and rename it over <dest>, so <dest> is never half written. Refuses
# outside the image and for a <dest> outside SCENARIO_ROOT.
_scenario_place() {
    local src="$1" dest="$2" step="$3" tmp
    require_ci_image "${step}"
    [[ -n "${SCENARIO_ROOT:-}" && "${dest}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "${step}: refused: ${dest} is not under SCENARIO_ROOT ${SCENARIO_ROOT:-}"
    tmp="$(mktemp "$(dirname "${dest}")/.scenario-place.XXXXXX")" \
        || fail "${step}: could not create a temp file beside ${dest}"
    cp -- "${src}" "${tmp}" || fail "${step}: could not copy ${src} beside ${dest}"
    chmod 0755 "${tmp}" || fail "${step}: chmod 0755 failed beside ${dest}"
    mv -f -- "${tmp}" "${dest}" || fail "${step}: could not rename into ${dest}"
}

# _scenario_check_shim_at <path> <step>: fail unless <path> holds a regular
# file, not a symlink, carrying the shim's marker and executable, with an
# executable regular-file copy that is not the shim at <path>.real. This is
# the post-shim shape for both regular-file and versioned-link installs.
_scenario_check_shim_at() {
    local path="$1" step="$2"
    local real="${path}.real"
    [[ -e "${path}" || -L "${path}" ]] || fail "${step}: no file at ${path}"
    [[ ! -L "${path}" ]] || fail "${step}: ${path} is a symlink, not the shim"
    [[ -f "${path}" ]] || fail "${step}: ${path} is not a regular file"
    _scenario_is_shim "${path}" || fail "${step}: ${path} does not carry the shim's marker"
    [[ -x "${path}" ]] || fail "${step}: the shim at ${path} is not executable"
    [[ -f "${real}" && ! -L "${real}" && -x "${real}" ]] \
        || fail "${step}: no executable regular file behind the shim at ${real}"
    ! _scenario_is_shim "${real}" || fail "${step}: the file behind the shim at ${real} is the shim itself"
}

# Deliberate pre-0.12 contract: the shim check follows the installed old layout until migration.
check_ad_shim() {
    local step="${1:-the agent-director shim check}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_check_shim_at "${SCENARIO_AD_ROOT}/bin/agent-director" "${step}"
}

check_ad_admin_shim() {
    local step="${1:-the agent-director-admin shim check}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_check_shim_at "${SCENARIO_AD_ROOT}/admin/agent-director-admin" "${step}"
}

# _scenario_shim_over <path> <step>: copy the installed binary behind the
# shim, accepting regular files and validated version-store links. Only the
# entry and .real change; versions/, current and layout metadata stay intact.
# The caller has run both guards.
_scenario_shim_over() {
    local path="$1" step="$2" resolved ad_root scenario_root version
    [[ -f "${SCENARIO_AD_SHIM_SRC}" ]] && _scenario_is_shim "${SCENARIO_AD_SHIM_SRC}" \
        || fail "${step}: the shim ${SCENARIO_AD_SHIM_SRC} is missing or carries no marker"
    [[ -e "${path}" || -L "${path}" ]] || fail "${step}: no binary installed at ${path}"
    if [[ -L "${path}" ]]; then
        resolved="$(realpath -e -- "${path}" 2> /dev/null)" \
            || fail "${step}: ${path} is a dangling or unresolvable symlink"
        [[ -f "${resolved}" && -x "${resolved}" ]] \
            || fail "${step}: symlink target for ${path} is not a regular executable file"
        [[ "${resolved##*/}" == "${path##*/}" ]] \
            || fail "${step}: symlink target basename does not match ${path}"
        ad_root="$(realpath -e -- "${SCENARIO_AD_ROOT}" 2> /dev/null)" \
            || fail "${step}: could not resolve SCENARIO_AD_ROOT"
        scenario_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" \
            || fail "${step}: could not resolve SCENARIO_ROOT"
        [[ "${ad_root}" == "${scenario_root}"/* && "${resolved}" == "${scenario_root}"/* ]] \
            || fail "${step}: symlink target for ${path} is outside SCENARIO_ROOT"
        version="${resolved%/*}"
        version="${version#"${ad_root}/versions/"}"
        [[ "${resolved%/*}" == "${ad_root}/versions/${version}" && "${version}" =~ ^[0-9a-f]{64}$ ]] \
            || fail "${step}: symlink target for ${path} is outside the versioned install layout"
        ! _scenario_is_shim "${resolved}" \
            || fail "${step}: symlink target for ${path} is the shim itself"
    fi
    [[ -f "${path}" ]] || fail "${step}: ${path} is not a regular file"
    ! _scenario_is_shim "${path}" || fail "${step}: ${path} is already the shim; no binary to put behind it"
    # Copy the binary to .real, then rename the shim over the standard path:
    # cp follows an accepted link into a regular .real copy; mv replaces the
    # entry itself, never the immutable target. A failed placement leaves the
    # installed binary or link at the standard path until the shim is ready.
    _scenario_place "${path}" "${path}.real" "${step}"
    _scenario_place "${SCENARIO_AD_SHIM_SRC}" "${path}" "${step}"
    _scenario_check_shim_at "${path}" "${step}"
}

# Deliberate pre-0.12 contract: old clients resolve the legacy shim path before migration.
install_ad_shim() {
    local step="${1:-install the agent-director shim}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_shim_over "${SCENARIO_AD_ROOT}/bin/agent-director" "${step}"
    _scenario_place "${SCENARIO_FIXTURES}/agent-director-unresponsive.json" "${SCENARIO_AD_ROOT}/bin/agent-director-unresponsive.json" "${step}: captured envelope"
}

install_ad_admin_shim() {
    local step="${1:-install the agent-director-admin shim}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_shim_over "${SCENARIO_AD_ROOT}/admin/agent-director-admin" "${step}"
}

reshim_ad() {
    local step="${1:-re-shim after install.sh}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    install_ad_shim "${step}"
    # install.sh installs agent-director-admin too; 0.10.0 had none.
    if [[ -e "${SCENARIO_AD_ROOT}/admin/agent-director-admin" || -L "${SCENARIO_AD_ROOT}/admin/agent-director-admin" ]]; then
        install_ad_admin_shim "${step}: agent-director-admin"
    fi
}

# check_ad_runtime <binary> <record> [<step>]: the same assertion for image
# and installed runtimes, also usable by an expected-rejection control.
# Returns 1 for an identity mismatch; setup/read failures still fail the
# scenario. No row/state is inferred: only AD's version and the file digest.
# Successful observations are retained in SCENARIO_ROOT/ad-runtime.jsonl.
check_ad_runtime() {
    local binary="$1" record="$2" step="${3:-agent-director runtime provenance}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    local expected version commit digest observed actual observed_version observed_commit
    expected=$(jq -er '[.version, .commit, .binary_sha256]
        | if (all(.[]; type == "string" and length > 0)) then @tsv else error("identity fields missing") end' "${record}") \
        || fail "${step}: runtime record is missing or invalid"
    IFS=$'\t' read -r version commit digest <<< "${expected}"
    # Ordinary records take the same exact release form as the image-build
    # check (docker/ad-client-check.sh): X.Y.Z or a published X.Y.Z-rc.N pin.
    # Only a boolean candidate_overlay widens this to any prerelease/build.
    local version_re='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$'
    if jq -e '.candidate_overlay == true' "${record}" > /dev/null; then
        version_re='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'
    fi
    [[ "${version}" =~ ${version_re} && "${commit}" =~ ^[0-9a-f]{40}$ && "${digest}" =~ ^[0-9a-f]{64}$ ]] \
        || fail "${step}: runtime record has malformed identity fields"
    [[ -f "${binary}" && -x "${binary}" ]] || fail "${step}: runtime binary is missing or not executable"
    actual=$(sha256sum "${binary}") || fail "${step}: could not hash runtime binary"
    actual="${actual%% *}"
    # Check bytes before executing them. A negative leg must require this
    # specific mismatch; a missing file is never an expected rejection.
    if [[ "${actual}" != "${digest}" ]]; then
        printf 'ad-runtime rejected: binary digest mismatch for %s (expected %s, got %s)\n' "${binary}" "${digest}" "${actual}" >&2
        return 1
    fi
    observed=$("${binary}" version) || fail "${step}: runtime version probe failed"
    observed=$(jq -er '[.version, .commit]
        | if (all(.[]; type == "string" and length > 0)) then @tsv else error("identity fields missing") end' <<< "${observed}") \
        || fail "${step}: runtime version probe returned malformed identity"
    IFS=$'\t' read -r observed_version observed_commit <<< "${observed}"
    if [[ "${observed_version}" != "${version}" || "${observed_commit}" != "${commit}" ]]; then
        printf 'ad-runtime rejected: version/commit mismatch for %s\n' "${binary}" >&2
        return 1
    fi
    jq -nc --arg step "${step}" --arg path "${binary}" --arg version "${version}" \
        --arg commit "${commit}" --arg sha256 "${actual}" \
        '{step: $step, path: $path, version: $version, commit: $commit, sha256: $sha256}' \
        >> "${SCENARIO_ROOT}/ad-runtime.jsonl" || fail "${step}: could not retain runtime provenance"
    printf 'agent-director %s (%s) at %s; sha256 %s\n' "${version}" "${commit}" "${binary}" "${actual}"
}

# Real legacy displayed states require their own fresh HOME/store/socket.
# fmk setup has already isolated HOME and TMUX_TMPDIR before this call.
# Dynamic local bindings select only this install; the default remains current.
install_ad_legacy_displayed() {
    local step="${1:-install legacy displayed-state agent-director}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ ! -e "${SCENARIO_AD_ROOT}" ]] || fail "${step}: legacy install requires a fresh agent-director directory"
    local SCENARIO_RELEASE_BIN="${SCENARIO_LEGACY_AD_ROOT}/bin/agent-director"
    local SCENARIO_RELEASE_ADMIN="${SCENARIO_LEGACY_AD_ROOT}/admin/agent-director-admin"
    local SCENARIO_RELEASE_INSTALL_SH="${SCENARIO_LEGACY_AD_ROOT}/install/install.sh"
    local SCENARIO_RELEASE_RECORD="${SCENARIO_LEGACY_AD_ROOT}/release.json"
    install_ad_release "${step}"
}

ad_release_at_least() {
    local want="${1:-}" record="${2:-${SCENARIO_INSTALLED_AD_RECORD:-}}" field="${3:-version}" have w h i
    [[ "${want}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "ad_release_at_least: '${want}' is not a version X.Y.Z"
    [[ -n "${record}" ]] || return 1
    [[ -f "${record}" ]] || fail "ad_release_at_least ${want}: no release record at ${record}"
    have="$(jq -r --arg field "${field}" '.[$field] // .version // empty' "${record}")" || fail "ad_release_at_least ${want}: jq could not read ${record}"
    [[ "${have}" =~ ^([0-9]+\.[0-9]+\.[0-9]+)([-+].*)?$ ]] \
        || fail "ad_release_at_least ${want}: ${record}'s version '${have}' is not X.Y.Z"
    IFS=. read -r -a w <<< "${want}"
    IFS=. read -r -a h <<< "${BASH_REMATCH[1]}"
    for i in 0 1 2; do
        (( 10#${h[i]} > 10#${w[i]} )) && return 0
        (( 10#${h[i]} < 10#${w[i]} )) && return 1
    done
    return 0
}

install_ad_release() {
    local step="${1:-install the release with its install.sh}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    local rc=0 last journal=() backup n
    [[ -f "${SCENARIO_RELEASE_INSTALL_SH}" && -x "${SCENARIO_RELEASE_INSTALL_SH}" ]] \
        || fail "${step}: the release's install.sh is missing from the image (${SCENARIO_RELEASE_INSTALL_SH})"
    [[ -f "${SCENARIO_RELEASE_BIN}" && -x "${SCENARIO_RELEASE_BIN}" ]] \
        || fail "${step}: the release's binary is missing from the image (${SCENARIO_RELEASE_BIN})"
    [[ -f "${SCENARIO_RELEASE_ADMIN}" && -x "${SCENARIO_RELEASE_ADMIN}" ]] \
        || fail "${step}: the release's agent-director-admin is missing from the image (${SCENARIO_RELEASE_ADMIN})"
    check_ad_runtime "${SCENARIO_RELEASE_BIN}" "${SCENARIO_RELEASE_RECORD}" "${step}: image" \
        || fail "${step}: image runtime identity mismatch"
    local admin_digest installer_digest
    admin_digest=$(jq -er '.admin_sha256 | strings | select(test("^[0-9a-f]{64}$"))' "${SCENARIO_RELEASE_RECORD}") \
        || fail "${step}: release record has no admin digest"
    installer_digest=$(jq -er '.installer_sha256 | strings | select(test("^[0-9a-f]{64}$"))' "${SCENARIO_RELEASE_RECORD}") \
        || fail "${step}: release record has no installer digest"
    printf '%s  %s\n' "${admin_digest}" "${SCENARIO_RELEASE_ADMIN}" "${installer_digest}" "${SCENARIO_RELEASE_INSTALL_SH}" \
        | sha256sum --check --status || fail "${step}: admin/installer digest mismatch"
    _SCENARIO_INSTALL_COUNT=$(( _SCENARIO_INSTALL_COUNT + 1 ))
    AD_INSTALL_OUT="${SCENARIO_ROOT}/install-sh.${_SCENARIO_INSTALL_COUNT}.out"
    # 0.17.x's install.sh exits 2 on the journal flags; 0.18.0 and later need
    # them to cross a store below schema v16, and ignore them otherwise. The
    # backup directory must not exist yet; its parent must.
    # Candidate overlays may retain the base's older installer. Select its
    # accepted flags independently of the candidate binary's version.
    if ad_release_at_least 0.18.0 "${SCENARIO_RELEASE_RECORD}" installer_version; then
        n="${_SCENARIO_INSTALL_COUNT}"
        backup="${SCENARIO_ROOT}/ad-journal-backup.${n}"
        while [[ -e "${backup}" || -L "${backup}" ]]; do
            n=$(( n + 1 ))
            backup="${SCENARIO_ROOT}/ad-journal-backup.${n}"
        done
        journal=(--journal-maintenance-window --journal-roots-complete --journal-backup "${backup}")
    fi
    (cd "${HOME}" && "${SCENARIO_RELEASE_INSTALL_SH}" --binary "${SCENARIO_RELEASE_BIN}" \
        --admin-binary "${SCENARIO_RELEASE_ADMIN}" --no-symlink --no-hooks "${journal[@]}") \
        < /dev/null > "${AD_INSTALL_OUT}" 2>&1 || rc=$?
    if [[ "${rc}" -ne 0 ]]; then
        # Indented, so no line of it can pass for the runner's FAIL line.
        sed 's/^/  | /' "${AD_INSTALL_OUT}" >&2
        # install.sh starts its own error lines with `install.sh:`.
        last="$(grep '^install\.sh:' "${AD_INSTALL_OUT}" | tail -n 1 || true)"
        [[ -n "${last}" ]] || last="$(grep -v '^[[:space:]]*$' "${AD_INSTALL_OUT}" | tail -n 1 || true)"
        fail "${step}: install.sh exited ${rc}: ${last:-no output}"
    fi
    _scenario_ad_contract release
    _SCENARIO_REAL_AD_SHIM_LOG="${SCENARIO_AD_SHIM_LOG}"
    reshim_ad "${step}: re-shim"
    check_ad_admin_shim "${step}: agent-director-admin"
    check_ad_runtime "${SCENARIO_AD_BIN}.real" "${SCENARIO_RELEASE_RECORD}" "${step}: installed" \
        || fail "${step}: installed runtime identity mismatch"
    printf '%s  %s\n' "${admin_digest}" "${SCENARIO_AD_ROOT}/admin/agent-director-admin.real" \
        | sha256sum --check --status || fail "${step}: installed admin digest mismatch"
    SCENARIO_INSTALLED_AD_RECORD="${SCENARIO_RELEASE_RECORD}"
    # Historical fixtures keep their original argv. Modern fixture-origin
    # launches choose Typed explicitly; this is no production default.
    SCENARIO_CLAUDE_DELIVERY_ARGS=()
    if ad_release_at_least "$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" AGENT_DELIVERY_FLOOR_VERSION)"; then
        SCENARIO_CLAUDE_DELIVERY_ARGS=(--delivery typed)
    fi
}

# Deliberate pre-0.12 contract: old installs use the old layout, flags and
# result/store keys. Select only at install boundaries; swapping an old binary
# onto a migrated store must keep the release layout for the refusal tests.
_scenario_ad_contract() {
    SCENARIO_AD_CONTRACT_VERSION="$1"
    case "$1" in
        0.10.* | 0.11.*)
            SCENARIO_AD_ROOT="${HOME}/.agent-director"
            SCENARIO_AD_ID_FLAG=--claude-instance-id
            SCENARIO_AD_ID_COLUMN=claude_instance_id
            SCENARIO_AD_SESSION_KEY=claude_session_id
            SCENARIO_AD_ARGS_KEY=claude_args
            ;;
        *)
            SCENARIO_AD_ROOT="${HOME}/.config/agent-director"
            SCENARIO_AD_ID_FLAG=--instance-id
            SCENARIO_AD_ID_COLUMN=instance_id
            SCENARIO_AD_SESSION_KEY=session_id
            SCENARIO_AD_ARGS_KEY=agent_args
            ;;
    esac
    SCENARIO_AD_BIN="${SCENARIO_AD_ROOT}/bin/agent-director"
    SCENARIO_AD_SHIM_LOG="${SCENARIO_AD_ROOT}/bin/agent-director-shim.log"
}

# Deliberate pre-0.12 install layout: the real 0.10 binary and its client
# resolve ~/.agent-director; the release installer must migrate that directory.
install_ad_010() {
    local step="${1:-install agent-director 0.10.0}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_ad_contract "${SCENARIO_AD_010_VERSION}"
    local root="${SCENARIO_AD_ROOT}"
    [[ -f "${SCENARIO_AD_010_BIN}" && -x "${SCENARIO_AD_010_BIN}" ]] \
        || fail "${step}: agent-director 0.10.0's binary is missing from the image (${SCENARIO_AD_010_BIN})"
    mkdir -p "${root}/bin" || fail "${step}: could not create ${root}/bin"
    # Five-digit modes, as install.sh sets them: they also clear a setgid bit
    # inherited from /tmp.
    chmod 00700 "${root}" && chmod 00755 "${root}/bin" || fail "${step}: could not set the modes of ${root}"
    _scenario_place "${SCENARIO_AD_010_BIN}" "${root}/bin/agent-director" "${step}"
    install_ad_shim "${step}"
}

swap_ad_binary() {
    local what="${1:-}"
    local step="${2:-swap the binary behind the agent-director shim to ${1:-}}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    local src
    case "${what}" in
        release) src="${SCENARIO_RELEASE_BIN}" ;;
        0.10.0) src="${SCENARIO_AD_010_BIN}" ;;
        /*) src="${what}" ;;
        *) fail "${step}: '${what}' is not release, 0.10.0 or an absolute path" ;;
    esac
    [[ -f "${src}" && -x "${src}" ]] || fail "${step}: ${src} is not an executable file"
    ! _scenario_is_shim "${src}" || fail "${step}: ${src} is the shim, not a binary"
    check_ad_shim "${step}: the shim before the swap"
    _scenario_place "${src}" "${SCENARIO_AD_ROOT}/bin/agent-director.real" "${step}"
    check_ad_shim "${step}"
}

hide_ad_install() {
    local step="${1:-move the agent-director shim and binary aside}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    local path="${SCENARIO_AD_ROOT}/bin/agent-director"
    local aside="${SCENARIO_ROOT}/ad-aside"
    [[ ! -e "${aside}" ]] || fail "${step}: ${aside} already exists (hidden twice?)"
    check_ad_shim "${step}: the shim before hiding"
    mkdir -p "${aside}" || fail "${step}: could not create ${aside}"
    # The shim first, so the client never finds the standard path without it.
    mv -- "${path}" "${aside}/agent-director" || fail "${step}: could not move ${path} aside"
    if ! mv -- "${path}.real" "${aside}/agent-director.real"; then
        # Put the shim back, so a failed hide leaves the install as it was.
        mv -- "${aside}/agent-director" "${path}" && rmdir -- "${aside}" \
            || fail "${step}: could not move ${path}.real aside, nor put the shim back from ${aside}: the install is half hidden"
        fail "${step}: could not move ${path}.real aside (the shim is back at ${path})"
    fi
    [[ ! -e "${path}" && ! -L "${path}" ]] || fail "${step}: a file is still at ${path}"
}

restore_ad_install() {
    local step="${1:-restore the agent-director shim and binary}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    local path="${SCENARIO_AD_ROOT}/bin/agent-director"
    local aside="${SCENARIO_ROOT}/ad-aside"
    [[ -f "${aside}/agent-director" && -f "${aside}/agent-director.real" ]] \
        || fail "${step}: nothing hidden in ${aside}"
    [[ ! -e "${path}" && ! -L "${path}" ]] || fail "${step}: a file is already at ${path}"
    # The binary first, so the shim never runs without one behind it.
    mv -- "${aside}/agent-director.real" "${path}.real" || fail "${step}: could not restore ${path}.real"
    if ! mv -- "${aside}/agent-director" "${path}"; then
        # Move the binary aside again, so a failed restore leaves the install hidden.
        mv -- "${path}.real" "${aside}/agent-director.real" \
            || fail "${step}: could not restore ${path}, nor move ${path}.real back to ${aside}: the install is half restored"
        fail "${step}: could not restore ${path} (the install is still hidden in ${aside})"
    fi
    rmdir -- "${aside}" || fail "${step}: could not remove ${aside}"
    check_ad_shim "${step}"
}

# _scenario_stand_in_settings <step> <version|unparseable> <reject|pass>:
# write the stand-in's settings file beside the binary behind the shim
# ($HOME/.config/agent-director/bin/agent-director.real.settings), atomically, in
# fixtures/ad-version-stand-in.sh's format, its release_bin the image's
# release binary. The caller has run both guards. Refuses a bin directory
# that is not under SCENARIO_ROOT or resolves outside it.
_scenario_stand_in_settings() {
    local step="$1" version="$2" reuse="$3" bin="${SCENARIO_AD_ROOT}/bin" real_root real_bin
    [[ -n "${version}" && "${version}" != *[[:cntrl:]]* ]] \
        || fail "${step}: version '${version}' is empty or holds a control character"
    [[ "${reuse}" == reject || "${reuse}" == pass ]] || fail "${step}: '${reuse}' is neither reject nor pass"
    [[ -f "${SCENARIO_RELEASE_BIN}" && -x "${SCENARIO_RELEASE_BIN}" ]] \
        || fail "${step}: the release's binary is missing from the image (${SCENARIO_RELEASE_BIN})"
    [[ -d "${bin}" && "${bin}" == "${SCENARIO_ROOT}"/* ]] || fail "${step}: refused: ${bin} is not a directory under SCENARIO_ROOT"
    real_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" || fail "${step}: cannot resolve SCENARIO_ROOT ${SCENARIO_ROOT}"
    real_bin="$(realpath -e -- "${bin}" 2> /dev/null)" || fail "${step}: cannot resolve ${bin}"
    [[ "${real_bin}" == "${real_root}"/* ]] \
        || fail "${step}: refused: ${bin} resolves to ${real_bin}, which is not under SCENARIO_ROOT ${real_root}"
    if [[ "${version}" == unparseable ]]; then
        printf '%s\n' '# ad-version-stand-in settings (scenario.sh)' report=unparseable \
            "reuse_finished=${reuse}" "release_bin=${SCENARIO_RELEASE_BIN}"
    else
        printf '%s\n' '# ad-version-stand-in settings (scenario.sh)' report=version "version=${version}" \
            "reuse_finished=${reuse}" "release_bin=${SCENARIO_RELEASE_BIN}"
    fi | write_file "${bin}/agent-director.real.settings" 0644
}

# _scenario_check_stand_in <step>: fail unless the binary behind the shim
# at the standard path carries the stand-in's marker and its settings file
# is beside it.
_scenario_check_stand_in() {
    local real="${SCENARIO_AD_ROOT}/bin/agent-director.real"
    grep -qxF -- "${SCENARIO_AD_STAND_IN_MARKER}" "${real}" 2> /dev/null \
        || fail "$1: the binary behind the shim at ${real} is not the version stand-in"
    [[ -f "${real}.settings" ]] || fail "$1: no stand-in settings at ${real}.settings"
}

install_ad_stand_in() {
    local version="${1:-}" reuse="${2:-}"
    local step="${3:-install the agent-director version stand-in (${1:-} ${2:-}) behind the shim}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ -f "${SCENARIO_AD_STAND_IN_SRC}" ]] && grep -qxF -- "${SCENARIO_AD_STAND_IN_MARKER}" "${SCENARIO_AD_STAND_IN_SRC}" \
        || fail "${step}: the stand-in ${SCENARIO_AD_STAND_IN_SRC} is missing or carries no marker"
    check_ad_shim "${step}: the shim before the stand-in"
    # The settings first: the stand-in reads them at each call.
    _scenario_stand_in_settings "${step}" "${version}" "${reuse}"
    swap_ad_binary "${SCENARIO_AD_STAND_IN_SRC}" "${step}"
    _scenario_check_stand_in "${step}"
}

restore_ad_install_with_stand_in() {
    local version="${1:-}" reuse="${2:-}"
    local step="${3:-restore the agent-director shim with the version stand-in (${1:-} ${2:-}) behind it}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    local path="${SCENARIO_AD_ROOT}/bin/agent-director"
    local aside="${SCENARIO_ROOT}/ad-aside"
    [[ -f "${SCENARIO_AD_STAND_IN_SRC}" ]] && grep -qxF -- "${SCENARIO_AD_STAND_IN_MARKER}" "${SCENARIO_AD_STAND_IN_SRC}" \
        || fail "${step}: the stand-in ${SCENARIO_AD_STAND_IN_SRC} is missing or carries no marker"
    [[ -f "${aside}/agent-director" && -f "${aside}/agent-director.real" ]] \
        || fail "${step}: nothing hidden in ${aside}"
    [[ ! -e "${path}" && ! -L "${path}" ]] || fail "${step}: a file is already at ${path}"
    [[ ! -e "${path}.real" && ! -L "${path}.real" ]] || fail "${step}: a file is already at ${path}.real"
    _scenario_is_shim "${aside}/agent-director" || fail "${step}: ${aside}/agent-director is not the shim"
    _scenario_stand_in_settings "${step}" "${version}" "${reuse}"
    # The stand-in first, so the shim never runs without a binary behind it.
    _scenario_place "${SCENARIO_AD_STAND_IN_SRC}" "${path}.real" "${step}"
    if ! mv -- "${aside}/agent-director" "${path}"; then
        # Take the stand-in away again, so a failed restore leaves the install hidden.
        rm -f -- "${path}.real" \
            || fail "${step}: could not restore ${path}, nor remove the stand-in at ${path}.real: the install is half restored"
        fail "${step}: could not restore ${path} (the install is still hidden in ${aside})"
    fi
    # The binary that was hidden with the shim is not put back.
    rm -f -- "${aside}/agent-director.real" || fail "${step}: could not remove the hidden binary ${aside}/agent-director.real"
    rmdir -- "${aside}" || fail "${step}: could not remove ${aside}"
    check_ad_shim "${step}"
    _scenario_check_stand_in "${step}"
}

# Deliberate pre-0.12 contract: harness calls use the installed old path before migration.
ad() {
    require_ci_image "ad $*"
    require_scenario_home "ad $*"
    "${SCENARIO_AD_ROOT}/bin/agent-director" "$@"
}

# Deliberate pre-0.12 contract: captured harness calls use the installed old path before migration.
# AD_* describes the final physical attempt; timestamps use the shim's epoch
# microsecond clock. A deadline stops new attempts, never an in-flight command.
ad_capture() {
    require_ci_image "ad_capture $*"
    require_scenario_home "ad_capture $*"
    local attempt=1 max_attempts="${_SCENARIO_AD_CAPTURE_ATTEMPTS:-1}" now remaining delay stamp
    local deadline="${_SCENARIO_AD_CAPTURE_DEADLINE_MS:-}"
    AD_RC=124 AD_OUT="" AD_ERR="" AD_STARTED_US="" AD_FINISHED_US=""
    while :; do
        if [[ -n "${deadline}" ]]; then
            now="$(_scenario_monotonic_ms)" || return 1
            if (( now >= deadline )); then
                [[ -n "${AD_OUT}" ]] && break
                return 1
            fi
        fi
        _SCENARIO_AD_COUNT=$(( _SCENARIO_AD_COUNT + 1 ))
        AD_OUT="${SCENARIO_ROOT}/ad.${_SCENARIO_AD_COUNT}.out"
        AD_ERR="${SCENARIO_ROOT}/ad.${_SCENARIO_AD_COUNT}.err"
        AD_RC=0
        stamp="${EPOCHREALTIME/,/.}"
        AD_STARTED_US=$(( 10#${stamp%.*} * 1000000 + 10#${stamp#*.} ))
        "${SCENARIO_AD_ROOT}/bin/agent-director" "$@" > "${AD_OUT}" 2> "${AD_ERR}" || AD_RC=$?
        stamp="${EPOCHREALTIME/,/.}"
        AD_FINISHED_US=$(( 10#${stamp%.*} * 1000000 + 10#${stamp#*.} ))
        (( AD_RC != 0 && attempt < max_attempts )) || break
        case "${1:-}" in get | get-many | list | status) ;; *) break ;; esac
        # AD caller-contract.md, active row checks: a read may return
        # ErrStoreBusy on contention/allowance expiry. Never retry CSCB calls,
        # lifecycle/input verbs, malformed errors or another error class.
        jq -es 'length==1 and .[0].err_name=="ErrStoreBusy"' "${AD_ERR}" > /dev/null 2>&1 || break
        attempt=$(( attempt + 1 ))
        if [[ -n "${deadline}" ]]; then
            now="$(_scenario_monotonic_ms)" || return 1
            remaining=$(( deadline - now ))
            (( remaining > 0 )) || break
            (( remaining > 250 )) && remaining=250
            printf -v delay '0.%03d' "${remaining}"
            sleep "${delay}"
        else
            sleep 0.25
        fi
    done
}

# Integer monotonic milliseconds, separate from the epoch timestamps above.
# Offline controls override this function and sleep; no real clock is required.
_scenario_monotonic_ms() {
    require_ci_image _scenario_monotonic_ms
    require_scenario_home _scenario_monotonic_ms
    python3 -c 'import time; print(time.monotonic_ns() // 1000000)'
}

# Wrapper options never reach AD. No deadline means the existing untimed API.
# Only an expiry before the first call (or a clock failure) returns nonzero;
# after an AD answer, inspect AD_RC and enforce the caller's completion bound.
ad_capture_retry() {
    require_ci_image "ad_capture_retry $*"
    require_scenario_home "ad_capture_retry $*"
    local _SCENARIO_AD_CAPTURE_ATTEMPTS=5 _SCENARIO_AD_CAPTURE_DEADLINE_MS=""
    if [[ "${1:-}" == --deadline-ms ]]; then
        (( $# >= 4 )) && [[ "$2" =~ ^(0|[1-9][0-9]{0,14})$ && "$3" == -- ]] \
            || fail 'ad_capture_retry: expected --deadline-ms <absolute monotonic integer ms> -- <AD argv>'
        _SCENARIO_AD_CAPTURE_DEADLINE_MS="$2"
        shift 3
    fi
    ad_capture "$@"
}

# Scope retries to one assertion's reads; default/polled calls stay single-try.
with_ad_read_retry() {
    require_ci_image "with_ad_read_retry $*"
    require_scenario_home "with_ad_read_retry $*"
    declare -F -- "${1:-}" > /dev/null || fail 'with_ad_read_retry: expected a shell function'
    local _SCENARIO_AD_CAPTURE_ATTEMPTS=5 predicate="$1"
    shift
    "${predicate}" "$@"
}

ad_admin() {
    require_ci_image "ad_admin $*"
    require_scenario_home "ad_admin $*"
    "${SCENARIO_AD_ROOT}/admin/agent-director-admin" "$@"
}

ad_admin_capture() {
    require_ci_image "ad_admin_capture $*"
    require_scenario_home "ad_admin_capture $*"
    _SCENARIO_AD_COUNT=$(( _SCENARIO_AD_COUNT + 1 ))
    AD_OUT="${SCENARIO_ROOT}/ad.${_SCENARIO_AD_COUNT}.out"
    AD_ERR="${SCENARIO_ROOT}/ad.${_SCENARIO_AD_COUNT}.err"
    AD_RC=0
    "${SCENARIO_AD_ROOT}/admin/agent-director-admin" "$@" > "${AD_OUT}" 2> "${AD_ERR}" || AD_RC=$?
}

# ---------------------------------------------------------------------------
# The scenario store
# ---------------------------------------------------------------------------

# Bound on waiting for agent-director's lock on the store, in milliseconds.
SCENARIO_STORE_BUSY_MS=5000

ad_store_edit() {
    require_ci_image "ad_store_edit"
    require_scenario_home "ad_store_edit"
    local db="${SCENARIO_AD_ROOT}/state.db" statement out
    (( $# == 1 )) || fail "ad_store_edit: takes one statement, not $# arguments"
    statement="$1"
    # One statement: no `;` but an optional one at its end.
    statement="${statement%"${statement##*[![:space:]]}"}"
    statement="${statement%;}"
    [[ "${statement}" =~ [^[:space:]] ]] || fail "ad_store_edit: the statement is empty"
    [[ "${statement}" != *';'* ]] \
        || fail "ad_store_edit: '$1' is more than one statement (a ';' before its end)"
    [[ -f "${db}" ]] || fail "ad_store_edit: no store at ${db}"
    out="$(sqlite3 -batch -bail -cmd ".timeout ${SCENARIO_STORE_BUSY_MS}" "${db}" "${statement};" 2>&1)" \
        || fail "ad_store_edit: sqlite3 failed on '${statement}': ${out//$'\n'/ }"
    if [[ -n "${out}" ]]; then
        printf '%s\n' "${out}"
    fi
}

ad_store_id() {
    require_ci_image "ad_store_id"
    require_scenario_home "ad_store_id"
    local db="${SCENARIO_AD_ROOT}/state.db" out
    [[ -f "${db}" ]] || fail "ad_store_id: no store at ${db}"
    out="$(sqlite3 -batch -bail -readonly -cmd ".timeout ${SCENARIO_STORE_BUSY_MS}" "${db}" \
        "SELECT value FROM store_meta WHERE key = 'store_id';" 2>&1)" \
        || fail "ad_store_id: ${db} has no readable store id (a store from before store ids, such as 0.10.0's, has no store_meta table): ${out//$'\n'/ }"
    [[ -n "${out}" ]] || fail "ad_store_id: ${db}'s store_meta has no store_id row"
    [[ "${out}" =~ ^[0-9a-f]{16}$ ]] \
        || fail "ad_store_id: ${db}'s store id '${out//$'\n'/ }' is not 16 lowercase hex characters"
    printf '%s\n' "${out}"
}

ad_store_row() {
    local id="${1:-}" step
    step="ad_store_row ${id}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    (( $# == 1 )) || fail "${step}: takes one instance id, not $# arguments"
    _scenario_check_instance_id "${step}" "${id}"
    _scenario_row_json "${step}" "${id}"
}

ad_store_peek() {
    local id="${1:-}" step out
    step="ad_store_peek ${id}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    (( $# == 1 )) || fail "${step}: takes one instance id, not $# arguments"
    _scenario_check_instance_id "${step}" "${id}"
    out="$(_scenario_store_read "${step}" "SELECT * FROM spawns WHERE ${SCENARIO_AD_ID_COLUMN} = '${id}'" json)" || exit 1
    [[ -n "${out}" ]] || return 0
    jq -c '.[0]
        | if (.labels | type) == "string" then .labels = (.labels | fromjson? // .labels) else . end
        | if (.launch_started_at | type) == "number" then
              .launch_started_at = ((.launch_started_at / 1000 | floor | todate | rtrimstr("Z"))
                  + "." + ((.launch_started_at % 1000) + 1000 | tostring | .[1:]) + "Z")
          else . end
        | with_entries(select(.value != null))' <<< "${out}" \
        || fail "${step}: jq could not read the row: ${out//$'\n'/ }"
}

ad_store_no_agent_pane() {
    local step="$1" id="$2" pane="%999999" panes out
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_check_instance_id "${step}" "${id}"
    panes="$("${SCENARIO_REAL_TMUX}" list-panes -a -F '#{pane_id}')" || fail "${step}: tmux could not list the panes"
    ! grep -qxF -- "${pane}" <<< "${panes}" || fail "${step}: a pane ${pane} exists"
    out="$(ad_store_edit "UPDATE spawns SET pane_id = '${pane}', row_version = row_version + 1 WHERE instance_id = '${id}' AND pane_id IS NOT NULL AND pid IS NOT NULL RETURNING instance_id")" \
        || exit 1
    [[ "${out}" == "${id}" ]] || fail "${step}: the pane-id edit of ${id} changed no row (no recorded pane or pid)"
    echo "${TEST_NAME}: ${step}: ${id}'s row records pane ${pane}, which no pane has; its worker runs on"
}

# Deliberate pre-0.12 contract: backup reads the pre-upgrade store before migration.
ad_store_backup() {
    local dest="${1:-}" step db real_root real_dir out
    step="ad_store_backup ${dest}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    db="${SCENARIO_AD_ROOT}/state.db"
    (( $# == 1 )) || fail "${step}: takes one destination, not $# arguments"
    [[ "${dest}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "${step}: refused: ${dest} is not under SCENARIO_ROOT ${SCENARIO_ROOT}"
    # The path goes inside the dot-command's single quotes.
    [[ "${dest}" != *[\'[:cntrl:]]* ]] || fail "${step}: the path holds a ' or a control character"
    [[ ! -e "${dest}" && ! -L "${dest}" ]] || fail "${step}: ${dest} already exists"
    real_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" \
        || fail "${step}: cannot resolve SCENARIO_ROOT ${SCENARIO_ROOT}"
    real_dir="$(realpath -e -- "$(dirname -- "${dest}")" 2> /dev/null)" \
        || fail "${step}: the directory of ${dest} does not exist"
    [[ "${real_dir}" == "${real_root}" || "${real_dir}" == "${real_root}"/* ]] \
        || fail "${step}: refused: the directory of ${dest} resolves to ${real_dir}, which is not under SCENARIO_ROOT ${real_root}"
    [[ -f "${db}" ]] || fail "${step}: no store at ${db}"
    out="$(sqlite3 -batch -bail -readonly -cmd ".timeout ${SCENARIO_STORE_BUSY_MS}" "${db}" ".backup '${dest}'" 2>&1)" \
        || fail "${step}: sqlite3 .backup failed: ${out//$'\n'/ }"
    [[ -f "${dest}" ]] || fail "${step}: sqlite3 .backup wrote no file at ${dest}"
    out="$(sqlite3 -batch -bail -readonly "${dest}" "PRAGMA integrity_check;" 2>&1)" \
        || fail "${step}: sqlite3 could not check the copy ${dest}: ${out//$'\n'/ }"
    [[ "${out}" == ok ]] || fail "${step}: the copy's integrity check reads '${out//$'\n'/ }', not ok"
}

ad_store_pending_no_launch() {
    require_ci_image "ad_store_pending_no_launch"
    require_scenario_home "ad_store_pending_no_launch"
    local id="${1:-}" step before after rv out
    step="ad_store_pending_no_launch ${id}"
    _scenario_check_instance_id "${step}" "${id}"
    before="$(_scenario_row_json "${step}" "${id}")" || exit 1
    rv="$(jq -r '.[0].row_version' <<< "${before}")"
    [[ "${rv}" =~ ^[0-9]+$ ]] || fail "${step}: the row's row_version reads '${rv}'"
    # One statement, guarded by the row_version read; RETURNING names the row it changed.
    out="$(ad_store_edit "UPDATE spawns SET state = 'pending', launch_started_at = NULL, launch_token = NULL, pid = NULL, proc_starttime = NULL, pane_id = NULL, pane_pid = NULL, pane_starttime = NULL, row_version = row_version + 1 WHERE instance_id = '${id}' AND row_version = ${rv} RETURNING instance_id")" \
        || exit 1
    [[ "${out}" == "${id}" ]] || fail "${step}: the row's row_version is no longer ${rv}: agent-director wrote it in between, and the edit wrote nothing"
    after="$(_scenario_row_json "${step}" "${id}")" || exit 1
    _scenario_row_diff_check "${step}" "${before}" "${after}" \
        "{\"state\": \"pending\", \"launch_started_at\": null, \"launch_token\": null, \"pid\": null, \"proc_starttime\": null, \"pane_id\": null, \"pane_pid\": null, \"pane_starttime\": null, \"row_version\": $(( rv + 1 ))}"
    # From 0.18.0 every read checks the rows it selects, and a pending row with
    # no launch start is past its grace: a harness read would mark it missing.
    ad_release_at_least 0.18.0 && return 0
    ad_capture_retry status --instance-id "${id}"
    [[ "${AD_RC}" == 0 ]] \
        || fail "${step}: the harness status read exited ${AD_RC}: $(tr '\n' ' ' < "${AD_ERR}")"
    jq -e 'type == "object" and .state == "pending" and (has("launch_started_at") | not)' "${AD_OUT}" > /dev/null 2>&1 \
        || fail "${step}: after the edit the row does not read pending with no launch start: $(tr '\n' ' ' < "${AD_OUT}")"
}

# ---------------------------------------------------------------------------
# Stub workers (fmk mode)
# ---------------------------------------------------------------------------

stub_mode() {
    local dir="${1:-}" mode="${2:-}" step m known=0 real_root real_dir file tmp
    step="stub_mode ${dir} ${mode}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ "${SCENARIO_FMK}" == 1 ]] || fail "${step}: stub modes are for fmk scripts only"
    for m in "${SCENARIO_STUB_MODES[@]}"; do
        [[ "${m}" == "${mode}" ]] && known=1
    done
    (( known )) || fail "${step}: unknown mode '${mode}' (${SCENARIO_STUB_MODES[*]})"
    [[ "${dir}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "${step}: refused: ${dir} is not under SCENARIO_ROOT ${SCENARIO_ROOT}"
    [[ -d "${dir}" ]] || fail "${step}: ${dir} is not a directory"
    real_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" \
        || fail "${step}: cannot resolve SCENARIO_ROOT ${SCENARIO_ROOT}"
    real_dir="$(realpath -e -- "${dir}" 2> /dev/null)" || fail "${step}: cannot resolve ${dir}"
    [[ "${real_dir}" == "${real_root}"/* ]] \
        || fail "${step}: refused: ${dir} resolves to ${real_dir}, which is not under SCENARIO_ROOT ${real_root}"
    [[ "${real_dir}" != *[$'\t\n']* ]] || fail "${step}: ${real_dir} holds a TAB or a newline"
    file="${SCENARIO_BIN}/${SCENARIO_STUB_MODES_NAME}"
    tmp="$(mktemp "${SCENARIO_BIN}/.scenario-stub-modes.XXXXXX")" \
        || fail "${step}: could not create a temp file beside ${file}"
    {
        if [[ -f "${file}" ]]; then
            cat -- "${file}"
        fi
        printf '%s\t%s\n' "${mode}" "${real_dir}"
    } > "${tmp}" || fail "${step}: could not write ${tmp}"
    # One rename, so a starting stub never reads a half-written file.
    mv -f -- "${tmp}" "${file}" || fail "${step}: could not rename into ${file}"
}

stub_report_delay() {
    local dir="${1:-}" seconds="${2:-}" step real_root real_dir file tmp
    step="stub_report_delay ${dir} ${seconds}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ "${SCENARIO_FMK}" == 1 ]] || fail "${step}: the stub's report-in delay is for fmk scripts only"
    [[ "${seconds}" =~ ^[0-9]+$ ]] || fail "${step}: '${seconds}' is not a whole number of seconds"
    [[ "${dir}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "${step}: refused: ${dir} is not under SCENARIO_ROOT ${SCENARIO_ROOT}"
    [[ -d "${dir}" ]] || fail "${step}: ${dir} is not a directory"
    real_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" \
        || fail "${step}: cannot resolve SCENARIO_ROOT ${SCENARIO_ROOT}"
    real_dir="$(realpath -e -- "${dir}" 2> /dev/null)" || fail "${step}: cannot resolve ${dir}"
    [[ "${real_dir}" == "${real_root}"/* ]] \
        || fail "${step}: refused: ${dir} resolves to ${real_dir}, which is not under SCENARIO_ROOT ${real_root}"
    [[ "${real_dir}" != *[$'\t\n']* ]] || fail "${step}: ${real_dir} holds a TAB or a newline"
    file="${SCENARIO_BIN}/${SCENARIO_STUB_DELAYS_NAME}"
    tmp="$(mktemp "${SCENARIO_BIN}/.scenario-stub-delays.XXXXXX")" \
        || fail "${step}: could not create a temp file beside ${file}"
    {
        if [[ -f "${file}" ]]; then
            cat -- "${file}"
        fi
        printf '%s\t%s\n' "$(( 10#${seconds} ))" "${real_dir}"
    } > "${tmp}" || fail "${step}: could not write ${tmp}"
    # One rename, so a starting stub never reads a half-written file.
    mv -f -- "${tmp}" "${file}" || fail "${step}: could not rename into ${file}"
}


stub_press_enter() {
    local target="${1:-}" step err exact rc=0
    step="stub_press_enter ${target}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ "${SCENARIO_FMK}" == 1 ]] || fail "${step}: the scenario's tmux server is for fmk scripts only"
    [[ -n "${target}" ]] || fail "${step}: no pane named"
    [[ "${TMUX_TMPDIR:-}" == "${SCENARIO_ROOT}/tmux" ]] \
        || fail "${step}: refused: TMUX_TMPDIR '${TMUX_TMPDIR:-}' is not the scenario's ${SCENARIO_ROOT}/tmux"
    [[ -z "${TMUX:-}" ]] || fail "${step}: refused: TMUX is set, naming another tmux server"
    # A pane id is exact; a session name is matched exactly (tmux's `=`, and a
    # `:` so it is read as a session, never as a window or a name prefix).
    case "${target}" in
        %*) exact="${target}" ;;
        *:*) exact="=${target}" ;;
        *) exact="=${target}:" ;;
    esac
    err="${SCENARIO_ROOT}/stub-press-enter.err"
    "${SCENARIO_REAL_TMUX}" send-keys -t "${exact}" Enter 2> "${err}" || rc=$?
    (( rc == 0 )) || fail "${step}: tmux send-keys exited ${rc}: $(tr '\n' ' ' < "${err}")"
}


# Harness addition (scenario 24, test-26, and scenario 13): release a stub
# lingering in `linger-on-exit` (fixtures/stub-claude.sh, LINGERING).
stub_release() {
    local target="${1:-}" timeout_s="${2:-${SCENARIO_STUB_RELEASE_S}}" step exact err pid marker rc=0
    step="stub_release ${target}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    [[ -n "${target}" ]] || fail "${step}: no pane named"
    _scenario_check_timeout "${timeout_s}" "${step}"
    # Named as for stub_press_enter: a pane id exactly, a session name exactly.
    case "${target}" in
        %*) exact="${target}" ;;
        *:*) exact="=${target}" ;;
        *) exact="=${target}:" ;;
    esac
    err="${SCENARIO_ROOT}/stub-release.err"
    pid="$("${SCENARIO_REAL_TMUX}" display-message -p -t "${exact}" '#{pane_pid}' 2> "${err}")" || rc=$?
    (( rc == 0 )) || fail "${step}: tmux display-message exited ${rc}: $(tr '\n' ' ' < "${err}")"
    [[ "${pid}" =~ ^[1-9][0-9]*$ ]] \
        || fail "${step}: no pane ${target} on the scenario's tmux server (tmux gave pane pid '${pid}')"
    marker="${SCENARIO_BIN}/${SCENARIO_STUB_LINGER_PREFIX}${pid}"
    pid_alive "${pid}" && [[ -f "${marker}" ]] \
        || fail "${step}: refused: the process of pane ${target} (pid ${pid}) is not a stub lingering in ${STUB_MODE_LINGER_ON_EXIT} (no ${marker})"
    kill -USR1 "${pid}" 2> "${err}" || fail "${step}: could not signal pid ${pid}: $(tr '\n' ' ' < "${err}")"
    _scenario_poll_until "${timeout_s}" _scenario_pid_gone "${pid}" \
        || fail "${step}: the released stub (pid ${pid}) still runs ${timeout_s}s after its release"
}

# A harness addition.
stub_type_line() {
    local target="${1:-}" text="${2:-}" step exact err rc=0
    step="stub_type_line ${target}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    (( $# == 2 )) || fail "${step}: takes <target> <line>"
    _scenario_tmux_check "${step}"
    [[ -n "${target}" ]] || fail "${step}: no pane named"
    [[ "${text}" =~ [^[:space:]] ]] || fail "${step}: the line is empty or blank (an Enter alone is stub_press_enter)"
    [[ "${text}" != *[[:cntrl:]]* ]] || fail "${step}: the line holds a control character"
    # The same exact targets as stub_press_enter.
    case "${target}" in
        %*) exact="${target}" ;;
        *:*) exact="=${target}" ;;
        *) exact="=${target}:" ;;
    esac
    err="${SCENARIO_ROOT}/stub-type-line.err"
    # The line as literal keys (-l: no key name is looked up), then Enter.
    "${SCENARIO_REAL_TMUX}" send-keys -t "${exact}" -l -- "${text}" 2> "${err}" || rc=$?
    (( rc == 0 )) || fail "${step}: tmux send-keys of the line exited ${rc}: $(tr '\n' ' ' < "${err}")"
    "${SCENARIO_REAL_TMUX}" send-keys -t "${exact}" Enter 2> "${err}" || rc=$?
    (( rc == 0 )) || fail "${step}: tmux send-keys of Enter exited ${rc}: $(tr '\n' ' ' < "${err}")"
}

stub_type_exit() {
    local target="${1:-}" step exact
    step="stub_type_exit ${target}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    [[ -n "${target}" ]] || fail "${step}: no pane or session named"
    # A pane id is exact; a session id or name is read as a session, matched
    # exactly (never as a window or a name prefix).
    case "${target}" in
        %*) exact="${target}" ;;
        *) exact="$(_scenario_session_target "${target}"):" ;;
    esac
    # The sentinel is no key name, so tmux types it as text.
    _scenario_tmux send-keys -t "${exact}" "${STUB_EXIT_SENTINEL}" Enter \
        || fail "${step}: tmux send-keys failed: $(_scenario_tmux_err)"
}

write_mcp_config() {
    local port="${1:-${SCENARIO_PORT:-}}" step dir
    step="write_mcp_config ${port}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ "${port}" =~ ^[1-9][0-9]*$ ]] && (( port <= 65535 )) || fail "${step}: '${port}' is not a port"
    dir="${HOME}/.claude"
    mkdir -p "${dir}" || fail "${step}: could not create ${dir}"
    write_file "${dir}/slack-mcp.json" << EOF
{
  "mcpServers": {
    "${SCENARIO_MCP_SERVER_NAME}": {
      "type": "http",
      "url": "http://127.0.0.1:${port}/mcp"
    }
  }
}
EOF
}

# ---------------------------------------------------------------------------
# The harness's tmux, store reads and labels (fmk mode)
# ---------------------------------------------------------------------------

# _scenario_tmux_check <step>: refuse outside fmk mode, and unless the
# scenario's shell talks to the scenario's own tmux server (TMUX_TMPDIR the
# scenario's, TMUX unset).
_scenario_tmux_check() {
    [[ "${SCENARIO_FMK}" == 1 ]] || fail "$1: the scenario's tmux server is for fmk scripts only"
    [[ "${TMUX_TMPDIR:-}" == "${SCENARIO_ROOT}/tmux" ]] \
        || fail "$1: refused: TMUX_TMPDIR '${TMUX_TMPDIR:-}' is not the scenario's ${SCENARIO_ROOT}/tmux"
    [[ -z "${TMUX:-}" ]] || fail "$1: refused: TMUX is set, naming another tmux server"
}

# _scenario_tmux <arg>...: the real tmux on the scenario's own server (found
# by TMUX_TMPDIR), from the scenario's own shell. Its standard error goes to
# a file that `_scenario_tmux_err` prints on one line.
_scenario_tmux() {
    "${SCENARIO_REAL_TMUX}" "$@" 2> "${SCENARIO_ROOT}/harness-tmux.err"
}

_scenario_tmux_err() {
    tr '\n' ' ' < "${SCENARIO_ROOT}/harness-tmux.err" 2> /dev/null || true
}

# _scenario_session_target <session>: tmux's exact target for a session id
# ($N, as it is) or a session name (=<name>, never a prefix of another's).
_scenario_session_target() {
    if [[ "$1" =~ ^\$[0-9]+$ ]]; then
        printf '%s\n' "$1"
    else
        printf '=%s\n' "$1"
    fi
}

# _scenario_session_id <step> <session>: print the session id ($N) of
# <session> on the scenario's tmux server; fail when there is none.
_scenario_session_id() {
    local step="$1" session="${2:-}" out
    [[ -n "${session}" ]] || fail "${step}: no session named"
    out="$(_scenario_tmux display-message -p -t "$(_scenario_session_target "${session}"):" '#{session_id}')" \
        || fail "${step}: no session '${session}' on the scenario's tmux server: $(_scenario_tmux_err)"
    [[ "${out}" =~ ^\$[0-9]+$ ]] || fail "${step}: tmux gave session id '${out}' for '${session}'"
    printf '%s\n' "${out}"
}

# _scenario_check_session_name <step> <name>: refuse a name tmux would not
# keep as given (it turns `.` and `:` into `_`) or that holds a control
# character.
_scenario_check_session_name() {
    [[ -n "$2" && "$2" != *[.:[:cntrl:]]* ]] \
        || fail "$1: session name '$2' is empty or holds '.', ':' or a control character"
}

# _scenario_free_session_name <prefix>: print <prefix>_<n> for the first <n>
# from 1 that no session on the scenario's tmux server holds.
_scenario_free_session_name() {
    local n=1
    while _scenario_tmux has-session -t "=$1_${n}"; do
        n=$(( n + 1 ))
    done
    printf '%s_%s\n' "$1" "${n}"
}

# _scenario_worker_pane <step> <session-id> [<token>]: print the worker pane
# of the session: the one pane whose @ad_pane is `<token> <its own pane id>`
# (any 16-hex token when <token> is empty). Without <token>, a session with
# no such pane and exactly one pane gives that pane. Fails otherwise.
_scenario_worker_pane() {
    local step="$1" sid="$2" token="${3:-}" out line p v found=() all=()
    out="$(_scenario_tmux list-panes -s -t "${sid}" -F '#{pane_id} #{@ad_pane}')" \
        || fail "${step}: could not list the panes of ${sid}: $(_scenario_tmux_err)"
    while IFS= read -r line; do
        [[ -n "${line}" ]] || continue
        p="${line%% *}"
        v="${line#* }"
        all+=("${p}")
        if [[ -n "${token}" ]]; then
            [[ "${v}" == "${token} ${p}" ]] && found+=("${p}")
        elif [[ "${v}" =~ ^[0-9a-f]{16}\ (%[0-9]+)$ && "${BASH_REMATCH[1]}" == "${p}" ]]; then
            found+=("${p}")
        fi
    done <<< "${out}"
    if (( ${#found[@]} == 0 )) && [[ -z "${token}" ]] && (( ${#all[@]} == 1 )); then
        found=("${all[0]}")
    fi
    (( ${#found[@]} == 1 )) \
        || fail "${step}: ${sid} has ${#found[@]} worker pane(s) carrying @ad_pane '${token:-<token>} <its pane id>', not one"
    printf '%s\n' "${found[0]}"
}

# _scenario_check_labels <step> <session-id> <pane-id> <name|-> <owner> <pane-label>:
# fail unless tmux reads the session's name (unless `-`), its own @ad_owner
# and the pane's own @ad_pane (each empty when unset) as given.
_scenario_check_labels() {
    local step="$1" sid="$2" pane="$3" name="$4" owner="$5" pane_label="$6" got
    if [[ "${name}" != - ]]; then
        got="$(_scenario_tmux display-message -p -t "${sid}:" '#{session_name}')" \
            || fail "${step}: could not read the name of ${sid}: $(_scenario_tmux_err)"
        [[ "${got}" == "${name}" ]] || fail "${step}: session ${sid} is named '${got}', not '${name}'"
    fi
    got="$(_scenario_tmux show-options -qv -t "${sid}" @ad_owner)" \
        || fail "${step}: could not read @ad_owner of ${sid}: $(_scenario_tmux_err)"
    [[ "${got}" == "${owner}" ]] || fail "${step}: session ${sid}'s @ad_owner reads '${got}', not '${owner}'"
    got="$(_scenario_tmux show-options -p -qv -t "${pane}" @ad_pane)" \
        || fail "${step}: could not read @ad_pane of ${pane}: $(_scenario_tmux_err)"
    [[ "${got}" == "${pane_label}" ]] || fail "${step}: pane ${pane}'s @ad_pane reads '${got}', not '${pane_label}'"
}

# _scenario_set_labels <step> <session-id> <pane-id> <owner> <pane-label>:
# set the session's @ad_owner and the pane's @ad_pane, then read them back.
_scenario_set_labels() {
    local step="$1" sid="$2" pane="$3" owner="$4" pane_label="$5"
    _scenario_tmux set-option -t "${sid}" @ad_owner "${owner}" \
        || fail "${step}: could not set @ad_owner on ${sid}: $(_scenario_tmux_err)"
    _scenario_tmux set-option -p -t "${pane}" @ad_pane "${pane_label}" \
        || fail "${step}: could not set @ad_pane on ${pane}: $(_scenario_tmux_err)"
    _scenario_check_labels "${step}" "${sid}" "${pane}" - "${owner}" "${pane_label}"
}

_scenario_check_instance_id() {
    [[ "$2" =~ ^[A-Za-z0-9._:@-]+$ ]] \
        || fail "$1: instance id '$2' is empty or holds a character other than letters, digits and ._:@-"
}

# _scenario_store_read <step> <query> [json]: one read-only sqlite3 query of
# the scenario store (both guards first); print its output (rows as a JSON
# array with `json`, nothing for no row); fail with sqlite3's error.
# Deliberate pre-0.12 contract: reads follow the pre-upgrade store until migration.
_scenario_store_read() {
    require_ci_image "$1"
    require_scenario_home "$1"
    local step="$1" query="$2" db="${SCENARIO_AD_ROOT}/state.db" out mode=()
    if [[ "${3:-}" == json ]]; then
        mode=(-json)
    fi
    [[ -f "${db}" ]] || fail "${step}: no store at ${db}"
    out="$(sqlite3 -batch -bail -readonly ${mode[@]+"${mode[@]}"} -cmd ".timeout ${SCENARIO_STORE_BUSY_MS}" "${db}" "${query};" 2>&1)" \
        || fail "${step}: sqlite3 failed on '${query}': ${out//$'\n'/ }"
    if [[ -n "${out}" ]]; then
        printf '%s\n' "${out}"
    fi
}

# Deliberate pre-0.12 store contract: select the installed stage's id column.
# _scenario_row_json <step> <instance-id>: print the row as a one-element
# JSON array; fail when no row has the id.
_scenario_row_json() {
    local out
    out="$(_scenario_store_read "$1" "SELECT * FROM spawns WHERE ${SCENARIO_AD_ID_COLUMN} = '$2'" json)" || exit 1
    [[ -n "${out}" ]] || fail "$1: no row has instance id $2"
    printf '%s\n' "${out}"
}

# _scenario_row_diff_check <step> <before> <after> <want>: fail unless the row
# after an edit (a one-element JSON array, as `_scenario_row_json` prints)
# holds <want>'s values (a JSON object) in <want>'s columns and its value
# before the edit in every other column.
_scenario_row_diff_check() {
    local step="$1" bad
    bad="$(jq -rn --argjson b "$2" --argjson a "$3" --argjson w "$4" '
        ($b[0]) as $b | ($a[0]) as $a
        | [ ($a | keys_unsorted[]) as $k | select(($w | has($k)) | not) | select($a[$k] != $b[$k])
            | "\($k) changed from \($b[$k] | tojson) to \($a[$k] | tojson)" ]
          + [ ($w | keys_unsorted[]) as $k | select($a[$k] != $w[$k])
            | "\($k) reads \($a[$k] | tojson), not \($w[$k] | tojson)" ]
          + (if ($a | keys) != ($b | keys) then ["the row'\''s columns changed"] else [] end)
        | join("; ")')" || fail "${step}: could not compare the row before and after the edit"
    [[ -z "${bad}" ]] || fail "${step}: after the edit, ${bad}"
}

ad_new_token() {
    local id="${1:-}" step="ad_new_token${1:+ $1}" current="" token t i
    require_ci_image "${step}"
    require_scenario_home "${step}"
    if (( $# > 0 )); then
        shift
    fi
    if [[ -n "${id}" ]]; then
        _scenario_check_instance_id "${step}" "${id}"
        if [[ -f "${SCENARIO_AD_ROOT}/state.db" ]]; then
            current="$(_scenario_store_read "${step}" "SELECT COALESCE(launch_token, '') FROM spawns WHERE instance_id = '${id}'")" \
                || exit 1
        fi
    fi
    for i in 1 2 3 4 5 6 7 8; do
        token="$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
        [[ "${token}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: could not read 8 random bytes (draw ${i})"
        [[ "${token}" != "${current}" ]] || continue
        for t in "$@"; do
            [[ "${token}" != "${t}" ]] || continue 2
        done
        printf '%s\n' "${token}"
        return 0
    done
    fail "${step}: no fresh token in 8 draws"
}

ad_other_store_id() {
    local step=ad_other_store_id own id i
    require_ci_image "${step}"
    require_scenario_home "${step}"
    own="$(ad_store_id)" || exit 1
    for i in 1 2 3 4 5 6 7 8; do
        id="$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
        [[ "${id}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: could not read 8 random bytes (draw ${i})"
        if [[ "${id}" != "${own}" ]]; then
            printf '%s\n' "${id}"
            return 0
        fi
    done
    fail "${step}: no other store id in 8 draws"
}

ad_owner_label() {
    local token="${1:-}" sid="${2:-}" id="${3:-}" store="${4:-}" step="ad_owner_label"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ "${token}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: token '${token}' is not 16 lowercase hex characters"
    [[ "${sid}" =~ ^\$[0-9]+$ ]] || fail "${step}: '${sid}' is not a tmux session id (\$N)"
    [[ -n "${id}" && "${id}" != *[[:cntrl:]]* ]] \
        || fail "${step}: instance id '${id}' is empty or holds a control character"
    if [[ -z "${store}" ]]; then
        store="$(ad_store_id)" || exit 1
    fi
    [[ "${store}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: store id '${store}' is not 16 lowercase hex characters"
    printf 'ad1 %s %s %s %s\n' "${token}" "${sid}" "${id}" "${store}"
}

ad_pane_label() {
    local token="${1:-}" pane="${2:-}" step="ad_pane_label"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ "${token}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: token '${token}' is not 16 lowercase hex characters"
    [[ "${pane}" =~ ^%[0-9]+$ ]] || fail "${step}: '${pane}' is not a tmux pane id (%N)"
    printf '%s %s\n' "${token}" "${pane}"
}

# ---------------------------------------------------------------------------
# Seeding (fmk mode seeding steps and rules)
# ---------------------------------------------------------------------------

# _scenario_seed <step> <kind> [-c <dir>] <name> [<instance-id>] <worker> [<arg>...]:
# the seeding helpers' one body. <kind> is leftover, unlabelled, env-only,
# borrowed or other-store; every kind but unlabelled takes <instance-id>.
_scenario_seed() {
    local step="$1" kind="$2" cwd name id="" out sid pane token="" store="" owner="" pane_label="" got
    shift 2
    _scenario_tmux_check "${step}"
    cwd="${SCENARIO_ROOT}"
    if [[ "${1:-}" == -c ]]; then
        (( $# >= 2 )) || fail "${step}: -c takes a directory"
        cwd="$2"
        shift 2
    fi
    name="${1:-}"
    (( $# > 0 )) || fail "${step}: no session name given"
    shift
    if [[ "${kind}" != unlabelled ]]; then
        id="${1:-}"
        (( $# > 0 )) || fail "${step}: no instance id given"
        shift
        _scenario_check_instance_id "${step}" "${id}"
    fi
    (( $# > 0 )) || fail "${step}: no worker command given"
    _scenario_check_session_name "${step}" "${name}"
    [[ -d "${cwd}" ]] || fail "${step}: working directory '${cwd}' is not a directory"
    if _scenario_tmux has-session -t "=${name}"; then
        fail "${step}: a session named ${name} already exists"
    fi
    local args=(new-session -d -P -F '#{session_id} #{pane_id}' -s "${name}" -c "${cwd}")
    if [[ "${kind}" == env-only ]]; then
        args+=(-e "AGENT_DIRECTOR_INSTANCE_ID=${id}")
    fi
    out="$(_scenario_tmux "${args[@]}" -- "$@")" \
        || fail "${step}: tmux new-session failed: $(_scenario_tmux_err)"
    read -r sid pane <<< "${out}"
    [[ "${sid}" =~ ^\$[0-9]+$ && "${pane}" =~ ^%[0-9]+$ ]] \
        || fail "${step}: tmux new-session printed '${out}', not a session id and a pane id"
    case "${kind}" in
        leftover | borrowed | other-store)
            token="$(ad_new_token "${id}")" || exit 1
            if [[ "${kind}" == other-store ]]; then
                store="$(ad_other_store_id)" || exit 1
            else
                store="$(ad_store_id)" || exit 1
            fi
            owner="$(ad_owner_label "${token}" "${sid}" "${id}" "${store}")" || exit 1
            pane_label="$(ad_pane_label "${token}" "${pane}")" || exit 1
            _scenario_set_labels "${step}" "${sid}" "${pane}" "${owner}" "${pane_label}"
            ;;
    esac
    _scenario_check_labels "${step}" "${sid}" "${pane}" "${name}" "${owner}" "${pane_label}"
    if [[ "${kind}" == env-only ]]; then
        got="$(_scenario_tmux show-environment -t "${sid}" AGENT_DIRECTOR_INSTANCE_ID)" \
            || fail "${step}: session ${sid} has no AGENT_DIRECTOR_INSTANCE_ID in its environment: $(_scenario_tmux_err)"
        [[ "${got}" == "AGENT_DIRECTOR_INSTANCE_ID=${id}" ]] \
            || fail "${step}: session ${sid}'s environment holds '${got}', not AGENT_DIRECTOR_INSTANCE_ID=${id}"
    fi
    SEEDED_SESSION_ID="${sid}"
    SEEDED_PANE_ID="${pane}"
    SEEDED_TOKEN="${token}"
    SEEDED_STORE_ID="${store}"
    printf '%s\n' "${sid} ${pane}${token:+ ${token}}${store:+ ${store}}"
}

seed_leftover() {
    require_ci_image "seed_leftover $*"
    require_scenario_home "seed_leftover $*"
    _scenario_seed "seed_leftover $*" leftover "$@"
}

seed_unlabelled() {
    require_ci_image "seed_unlabelled $*"
    require_scenario_home "seed_unlabelled $*"
    _scenario_seed "seed_unlabelled $*" unlabelled "$@"
}

seed_env_only() {
    require_ci_image "seed_env_only $*"
    require_scenario_home "seed_env_only $*"
    _scenario_seed "seed_env_only $*" env-only "$@"
}

seed_borrowed_name() {
    require_ci_image "seed_borrowed_name $*"
    require_scenario_home "seed_borrowed_name $*"
    _scenario_seed "seed_borrowed_name $*" borrowed "$@"
}

seed_other_store() {
    require_ci_image "seed_other_store $*"
    require_scenario_home "seed_other_store $*"
    _scenario_seed "seed_other_store $*" other-store "$@"
}

# ---------------------------------------------------------------------------
# The human's tmux steps (fmk mode)
# ---------------------------------------------------------------------------

relabel_session() {
    local session="${1:-}" given="${2:-}" step sid cur store old id current pane token owner pane_label
    step="relabel_session ${session}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    sid="$(_scenario_session_id "${step}" "${session}")" || exit 1
    cur="$(_scenario_tmux show-options -qv -t "${sid}" @ad_owner)" \
        || fail "${step}: could not read @ad_owner of ${sid}: $(_scenario_tmux_err)"
    store="$(ad_store_id)" || exit 1
    [[ "${cur}" =~ ^ad1\ ([0-9a-f]{16})\ (\$[0-9]+)\ (.+)\ ([0-9a-f]{16})$ \
        && "${BASH_REMATCH[2]}" == "${sid}" && "${BASH_REMATCH[4]}" == "${store}" ]] \
        || fail "${step}: session ${sid} carries no valid label of this store (its @ad_owner reads '${cur}')"
    old="${BASH_REMATCH[1]}"
    id="${BASH_REMATCH[3]}"
    _scenario_check_instance_id "${step}" "${id}"
    pane="$(_scenario_worker_pane "${step}" "${sid}" "${old}")" || exit 1
    if [[ -n "${given}" ]]; then
        [[ "${given}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: token '${given}' is not 16 lowercase hex characters"
        current="$(_scenario_store_read "${step}" "SELECT COALESCE(launch_token, '') FROM spawns WHERE instance_id = '${id}'")" \
            || exit 1
        [[ "${given}" != "${old}" && "${given}" != "${current}" ]] \
            || fail "${step}: token ${given} is the label's or the row's current launch token, not an earlier launch's"
        token="${given}"
    else
        token="$(ad_new_token "${id}" "${old}")" || exit 1
    fi
    owner="$(ad_owner_label "${token}" "${sid}" "${id}" "${store}")" || exit 1
    pane_label="$(ad_pane_label "${token}" "${pane}")" || exit 1
    _scenario_set_labels "${step}" "${sid}" "${pane}" "${owner}" "${pane_label}"
    SEEDED_SESSION_ID="${sid}"
    SEEDED_PANE_ID="${pane}"
    # shellcheck disable=SC2034 # read by the scripts that source this file
    SEEDED_TOKEN="${token}"
    # shellcheck disable=SC2034 # read by the scripts that source this file
    SEEDED_STORE_ID="${store}"
    printf '%s %s %s\n' "${sid}" "${pane}" "${token}"
}

attach_viewer() {
    local session="${1:-}" viewer="${2:-}" step sid vid group vgroup got
    step="attach_viewer ${session}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    sid="$(_scenario_session_id "${step}" "${session}")" || exit 1
    if [[ -z "${viewer}" ]]; then
        viewer="$(_scenario_free_session_name "${SCENARIO_TAG}_viewer")"
    fi
    _scenario_check_session_name "${step}" "${viewer}"
    if _scenario_tmux has-session -t "=${viewer}"; then
        fail "${step}: a session named ${viewer} already exists"
    fi
    vid="$(_scenario_tmux new-session -d -P -F '#{session_id}' -t "${sid}" -s "${viewer}")" \
        || fail "${step}: tmux new-session -t ${sid} failed: $(_scenario_tmux_err)"
    [[ "${vid}" =~ ^\$[0-9]+$ ]] || fail "${step}: tmux new-session printed '${vid}', not a session id"
    group="$(_scenario_tmux display-message -p -t "${sid}:" '#{session_group}')" \
        || fail "${step}: could not read the group of ${sid}: $(_scenario_tmux_err)"
    vgroup="$(_scenario_tmux display-message -p -t "${vid}:" '#{session_group}')" \
        || fail "${step}: could not read the group of ${vid}: $(_scenario_tmux_err)"
    [[ -n "${group}" && "${group}" == "${vgroup}" ]] \
        || fail "${step}: viewer ${vid} is in group '${vgroup}', not ${sid}'s group '${group}'"
    got="$(_scenario_tmux display-message -p -t "${vid}:" '#{session_name}')" || got=""
    [[ "${got}" == "${viewer}" ]] || fail "${step}: viewer ${vid} is named '${got}', not '${viewer}'"
    SEEDED_SESSION_ID="${vid}"
    printf '%s\n' "${vid}"
}

rename_session() {
    local session="${1:-}" new="${2:-}" step sid got
    step="rename_session ${session} ${new}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    sid="$(_scenario_session_id "${step}" "${session}")" || exit 1
    _scenario_check_session_name "${step}" "${new}"
    if _scenario_tmux has-session -t "=${new}"; then
        fail "${step}: a session named ${new} already exists"
    fi
    _scenario_tmux rename-session -t "${sid}" "${new}" \
        || fail "${step}: tmux rename-session failed: $(_scenario_tmux_err)"
    got="$(_scenario_tmux display-message -p -t "${sid}:" '#{session_name}')" \
        || fail "${step}: could not read the name of ${sid}: $(_scenario_tmux_err)"
    [[ "${got}" == "${new}" ]] || fail "${step}: session ${sid} is named '${got}', not '${new}'"
    printf '%s\n' "${sid}"
}

set_remain_on_exit() {
    local session="${1:-}" step sid out w got n=0
    step="set_remain_on_exit ${session}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    sid="$(_scenario_session_id "${step}" "${session}")" || exit 1
    out="$(_scenario_tmux list-windows -t "${sid}" -F '#{window_id}')" \
        || fail "${step}: could not list the windows of ${sid}: $(_scenario_tmux_err)"
    while IFS= read -r w; do
        [[ "${w}" =~ ^@[0-9]+$ ]] || continue
        _scenario_tmux set-option -w -t "${w}" remain-on-exit on \
            || fail "${step}: could not set remain-on-exit on window ${w}: $(_scenario_tmux_err)"
        got="$(_scenario_tmux show-options -w -qv -t "${w}" remain-on-exit)" || got=""
        [[ "${got}" == on ]] || fail "${step}: window ${w}'s remain-on-exit reads '${got}', not on"
        n=$(( n + 1 ))
    done <<< "${out}"
    (( n > 0 )) || fail "${step}: session ${sid} has no window"
}

ad_owner_global_set() {
    local value="${1:-}" step="ad_owner_global_set" token got
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    if [[ -z "${value}" ]]; then
        token="$(ad_new_token)" || exit 1
        # shellcheck disable=SC2016 # $0 is a literal tmux session id
        value="$(ad_owner_label "${token}" '$0' "${SCENARIO_TAG}_global")" || exit 1
    fi
    _scenario_tmux set-option -g @ad_owner "${value}" \
        || fail "${step}: tmux set-option -g @ad_owner failed: $(_scenario_tmux_err)"
    got="$(_scenario_tmux show-options -gqv @ad_owner)" \
        || fail "${step}: could not read the global @ad_owner: $(_scenario_tmux_err)"
    [[ "${got}" == "${value}" ]] || fail "${step}: the global @ad_owner reads '${got}', not '${value}'"
    printf '%s\n' "${value}"
}

ad_owner_global_unset() {
    local step="ad_owner_global_unset" scope got
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    _scenario_tmux set-option -gu @ad_owner \
        || fail "${step}: tmux set-option -gu @ad_owner failed: $(_scenario_tmux_err)"
    # The three scopes agent-director's lookup reads: global, server, global-window.
    for scope in -gqv -sqv -gwqv; do
        got="$(_scenario_tmux show-options "${scope}" @ad_owner)" \
            || fail "${step}: tmux show-options ${scope} @ad_owner failed: $(_scenario_tmux_err)"
        [[ -z "${got}" ]] || fail "${step}: tmux show-options ${scope} @ad_owner still reads '${got}'"
    done
}

respawn_worker_pane() {
    local target="${1:-}" step sid pane old_pid new_pid dead
    step="respawn_worker_pane ${target}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    (( $# >= 2 )) || fail "${step}: takes <pane-id|session> <command> [<arg>...]"
    shift
    if [[ "${target}" =~ ^%[0-9]+$ ]]; then
        pane="${target}"
    else
        sid="$(_scenario_session_id "${step}" "${target}")" || exit 1
        pane="$(_scenario_worker_pane "${step}" "${sid}")" || exit 1
    fi
    old_pid="$(_scenario_tmux display-message -p -t "${pane}" '#{pane_pid}')" \
        || fail "${step}: no pane ${pane} on the scenario's tmux server: $(_scenario_tmux_err)"
    _scenario_tmux respawn-pane -k -t "${pane}" -- "$@" \
        || fail "${step}: tmux respawn-pane failed: $(_scenario_tmux_err)"
    read -r new_pid dead <<< "$(_scenario_tmux display-message -p -t "${pane}" '#{pane_pid} #{pane_dead}')"
    [[ "${new_pid}" =~ ^[0-9]+$ && "${new_pid}" != "${old_pid}" && "${dead}" == 0 ]] \
        || fail "${step}: after the respawn pane ${pane} reads pid '${new_pid}' (was ${old_pid}), dead '${dead}': no new process runs in it"
    _scenario_poll_until 10 _scenario_pid_gone "${old_pid}" \
        || fail "${step}: the pane's old process ${old_pid} still runs 10 s after the respawn"
    printf '%s %s\n' "${pane}" "${new_pid}"
}

restart_tmux_server() {
    local name="${1:-${SCENARIO_TAG}_restart}" step out old_pid new_pid sid
    step="restart_tmux_server"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    _scenario_check_session_name "${step}" "${name}"
    out="$(_scenario_tmux list-sessions -F '#{pid}')" \
        || fail "${step}: no tmux server runs for the scenario: $(_scenario_tmux_err)"
    old_pid="${out%%$'\n'*}"
    [[ "${old_pid}" =~ ^[0-9]+$ ]] || fail "${step}: tmux gave server pid '${old_pid}'"
    _scenario_tmux kill-server || fail "${step}: tmux kill-server failed: $(_scenario_tmux_err)"
    _scenario_poll_until "${SCENARIO_TMUX_STOP_S}" _scenario_pid_gone "${old_pid}" \
        || fail "${step}: the old tmux server ${old_pid} still runs ${SCENARIO_TMUX_STOP_S} s after kill-server"
    out="$(_scenario_tmux new-session -d -P -F '#{pid} #{session_id}' -s "${name}")" \
        || fail "${step}: tmux new-session on the new server failed: $(_scenario_tmux_err)"
    read -r new_pid sid <<< "${out}"
    [[ "${new_pid}" =~ ^[0-9]+$ && "${new_pid}" != "${old_pid}" && "${sid}" =~ ^\$[0-9]+$ ]] \
        || fail "${step}: tmux new-session printed '${out}', not a new server's pid and a session id"
    pid_alive "${new_pid}" || fail "${step}: the new tmux server ${new_pid} is not running"
    printf '%s %s\n' "${new_pid}" "${sid}"
}

rebind_tmux_socket() {
    local name="${1:-}" step out line old_pid sock moved n=1 new_pid sid got
    step="rebind_tmux_socket"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    out="$(_scenario_tmux list-sessions -F '#{pid} #{socket_path}')" \
        || fail "${step}: no tmux server runs for the scenario: $(_scenario_tmux_err)"
    line="${out%%$'\n'*}"
    old_pid="${line%% *}"
    sock="${line#* }"
    [[ "${old_pid}" =~ ^[0-9]+$ ]] || fail "${step}: tmux gave server pid '${old_pid}'"
    [[ "${sock}" == "${SCENARIO_ROOT}/tmux/"* && -S "${sock}" ]] \
        || fail "${step}: refused: the server's socket '${sock}' is not a socket under ${SCENARIO_ROOT}/tmux"
    while [[ -e "${sock}.rebound-${n}" || -L "${sock}.rebound-${n}" ]]; do
        n=$(( n + 1 ))
    done
    moved="${sock}.rebound-${n}"
    if [[ -z "${name}" ]]; then
        name="${SCENARIO_TAG}_rebound_${n}"
    fi
    _scenario_check_session_name "${step}" "${name}"
    # The old server keeps its listening socket, now at the moved path.
    mv -- "${sock}" "${moved}" || fail "${step}: could not move ${sock} to ${moved}"
    out="$(_scenario_tmux new-session -d -P -F '#{pid} #{session_id}' -s "${name}")" \
        || fail "${step}: tmux new-session at ${sock} failed: $(_scenario_tmux_err)"
    read -r new_pid sid <<< "${out}"
    [[ "${new_pid}" =~ ^[0-9]+$ && "${new_pid}" != "${old_pid}" && "${sid}" =~ ^\$[0-9]+$ ]] \
        || fail "${step}: tmux new-session printed '${out}', not a new server's pid and a session id"
    [[ -S "${sock}" ]] || fail "${step}: no socket at ${sock} after the new server started"
    pid_alive "${old_pid}" || fail "${step}: the old tmux server ${old_pid} is gone"
    got="$("${SCENARIO_REAL_TMUX}" -S "${moved}" list-sessions -F '#{pid}' 2> /dev/null)" || got=""
    [[ "${got%%$'\n'*}" == "${old_pid}" ]] \
        || fail "${step}: the moved socket ${moved} answers with server pid '${got%%$'\n'*}', not the old server's ${old_pid}"
    # shellcheck disable=SC2034 # read by the scripts that source this file
    REBOUND_SOCKET="${moved}"
    printf '%s %s %s\n' "${new_pid}" "${sid}" "${moved}"
}

end_session() {
    local sid="${1:-}" step
    step="end_session ${sid}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    [[ "${sid}" =~ ^\$[0-9]+$ ]] || fail "${step}: '${sid}' is not a session id (\$N)"
    _scenario_tmux has-session -t "${sid}" \
        || fail "${step}: no session ${sid} on the scenario's tmux server: $(_scenario_tmux_err)"
    _scenario_tmux kill-session -t "${sid}" \
        || fail "${step}: tmux kill-session failed: $(_scenario_tmux_err)"
    if _scenario_tmux has-session -t "${sid}"; then
        fail "${step}: session ${sid} still exists after kill-session"
    fi
}

# ---------------------------------------------------------------------------
# agent-director's settings file (fmk mode; harness addition, scenarios 10, 20
# and 24 (test-22, test-23, test-26))
# ---------------------------------------------------------------------------

# The settings file's path relative to HOME, the `[tmux]` and `[pause]`
# table names and the pause wait's key, as the installed package exports
# them (AD_SETTINGS_RELATIVE_PATH, AD_TMUX_TABLE, AD_PAUSE_TABLE,
# AD_PAUSE_TIMEOUT_KEY), read through the printer at a shell's first
# write_ad_settings.
_SCENARIO_AD_SETTINGS_NAMES=()

# _scenario_ad_settings_names <step>: fill _SCENARIO_AD_SETTINGS_NAMES, once
# per shell; fail when the printer fails or a name is not of its kind.
_scenario_ad_settings_names() {
    local step="$1" entry value names=()
    (( ${#_SCENARIO_AD_SETTINGS_NAMES[@]} == 4 )) && return 0
    for entry in AD_SETTINGS_RELATIVE_PATH AD_TMUX_TABLE AD_PAUSE_TABLE AD_PAUSE_TIMEOUT_KEY; do
        value="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" "${entry}")" || fail "${step}: fmk-texts: ${entry}"
        names+=("${value}")
    done
    [[ -n "${names[0]}" && "${names[0]}" != /* && "/${names[0]}/" != */../* && "${names[0]}" != *[[:cntrl:]]* ]] \
        || fail "${step}: the package's AD_SETTINGS_RELATIVE_PATH '${names[0]}' is not a relative path inside HOME"
    for value in "${names[@]:1}"; do
        [[ "${value}" =~ ^[a-z_]+$ ]] || fail "${step}: the package gives table or key name '${value}', not a TOML bare key"
    done
    _SCENARIO_AD_SETTINGS_NAMES=("${names[@]}")
}

# _scenario_ad_settings_value <step> <name> <value>: fail unless <value> is
# one line of TOML value text: not empty, no control character.
_scenario_ad_settings_value() {
    [[ -n "$3" && "$3" != *[[:cntrl:]]* ]] || fail "$1: the value of $2 is empty or holds a control character"
}

# Deliberate pre-0.12 contract: settings live beside the real old binary until migration.
write_ad_settings() {
    local step="write_ad_settings $*" pause="" have_pause=0 pairs=() state_pairs=() seen=" " key value path dir real_root real_dir content settle_max
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ "${SCENARIO_FMK}" == 1 ]] || fail "${step}: the scenario HOME's agent-director settings are for fmk scripts only"
    while (( $# > 0 )); do
        case "$1" in
            --state)
                (( $# >= 2 )) || fail "${step}: --state takes <key>=<seconds>"
                key="${2%%=*}"
                value="${2#*=}"
                case "${key}" in
                    needs_intelligence_timeout_seconds | idle_screen_timeout_seconds)
                        [[ "${value}" =~ ^[1-9][0-9]{0,9}$ ]] && (( value <= 9223372036 )) \
                            || fail "${step}: state timeout must be an integer from 1 to 9223372036 seconds"
                        ;;
                    settle_ms)
                        # Test 26 alone opts in; keep the shared harness default
                        # and the AD release-gate filter configuration unchanged.
                        settle_max="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" AD_STATE_SETTLE_MAX_MS)" \
                            || fail "${step}: cannot read AD_STATE_SETTLE_MAX_MS"
                        [[ "${settle_max}" =~ ^[1-9][0-9]{0,8}$ && "${value}" =~ ^(0|[1-9][0-9]{0,8})$ ]] && (( value <= settle_max )) \
                            || fail "${step}: settle_ms must be integer milliseconds within AD_STATE_SETTLE_MAX_MS"
                        ;;
                    *) fail "${step}: unsupported state timeout key" ;;
                esac
                [[ "${seen}" != *" state:${key} "* ]] || fail "${step}: state timeout ${key} is given twice"
                seen+=" state:${key} "
                state_pairs+=("${key} = ${value}")
                shift 2
                ;;
            --pause)
                (( $# >= 2 )) || fail "${step}: --pause takes a value"
                (( ! have_pause )) || fail "${step}: --pause is given twice"
                _scenario_ad_settings_value "${step}" --pause "$2"
                have_pause=1
                pause="$2"
                shift 2
                ;;
            *=*)
                key="${1%%=*}"
                value="${1#*=}"
                [[ "${key}" =~ ^[a-z_][a-z0-9_]*$ ]] \
                    || fail "${step}: key '${key}' is not a TOML bare key of lowercase letters, digits and _"
                [[ "${seen}" != *" ${key} "* ]] || fail "${step}: ${key} is given twice"
                seen+="${key} "
                _scenario_ad_settings_value "${step}" "${key}" "${value}"
                pairs+=("${key} = ${value}")
                shift
                ;;
            *) fail "${step}: '$1' is not <key>=<value>, --pause <value> or --state <key>=<seconds>" ;;
        esac
    done
    _scenario_ad_settings_names "${step}"
    path="${HOME}/${_SCENARIO_AD_SETTINGS_NAMES[0]}"
    dir="${path%/*}"
    [[ "${path}" == "${SCENARIO_ROOT}"/* ]] || fail "${step}: refused: ${path} is not under SCENARIO_ROOT ${SCENARIO_ROOT}"
    if [[ -e "${path}" || -L "${path}" ]]; then
        [[ -f "${path}" && ! -L "${path}" ]] || fail "${step}: refused: ${path} is not a regular file"
    fi
    real_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" || fail "${step}: cannot resolve SCENARIO_ROOT ${SCENARIO_ROOT}"
    # The file's directory, when it exists, resolves under SCENARIO_ROOT before
    # anything is removed or created in it.
    if [[ -e "${dir}" || -L "${dir}" ]]; then
        real_dir="$(realpath -e -- "${dir}" 2> /dev/null)" || fail "${step}: cannot resolve ${dir}"
        [[ "${real_dir}" == "${real_root}"/* ]] \
            || fail "${step}: refused: ${dir} resolves to ${real_dir}, which is not under SCENARIO_ROOT ${real_root}"
    fi
    AD_SETTINGS_FILE="${path}"
    if (( ${#pairs[@]} == 0 && ${#state_pairs[@]} == 0 && ! have_pause )); then
        # No table: no file, so agent-director's defaults.
        rm -f -- "${path}" || fail "${step}: could not remove ${path}"
        [[ ! -e "${path}" ]] || fail "${step}: ${path} is still there after its removal"
        return 0
    fi
    mkdir -p -- "${dir}" || fail "${step}: could not create ${dir}"
    real_dir="$(realpath -e -- "${dir}" 2> /dev/null)" || fail "${step}: cannot resolve ${dir}"
    [[ "${real_dir}" == "${real_root}"/* ]] \
        || fail "${step}: refused: ${dir} resolves to ${real_dir}, which is not under SCENARIO_ROOT ${real_root}"
    content=""
    if (( ${#pairs[@]} > 0 )); then
        printf -v content '[%s]\n' "${_SCENARIO_AD_SETTINGS_NAMES[1]}"
        printf -v value '%s\n' "${pairs[@]}"
        content+="${value}"
    fi
    if (( have_pause )); then
        [[ -z "${content}" ]] || content+=$'\n'
        printf -v value '[%s]\n%s = %s\n' "${_SCENARIO_AD_SETTINGS_NAMES[2]}" "${_SCENARIO_AD_SETTINGS_NAMES[3]}" "${pause}"
        content+="${value}"
    fi
    if (( ${#state_pairs[@]} > 0 )); then
        [[ -z "${content}" ]] || content+=$'\n'
        content+=$'[state]\n'
        printf -v value '%s\n' "${state_pairs[@]}"
        content+="${value}"
    fi
    # One rename, so agent-director and CSCB never read half a file.
    write_file "${path}" 0644 < <(printf '%s' "${content}")
    [[ "$(cat -- "${path}" && printf x)" == "${content}x" ]] || fail "${step}: ${path} does not hold what was written"
}


# ---------------------------------------------------------------------------
# The human's filesystem steps (fmk mode; harness addition)
# ---------------------------------------------------------------------------

repoint_symlink() {
    local link="${1:-}" target="${2:-}" step real_root real_dir real_target tmp got
    step="repoint_symlink ${link} ${target}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ "${SCENARIO_FMK}" == 1 ]] || fail "${step}: the harness's filesystem steps are for fmk scripts only"
    (( $# == 2 )) || fail "${step}: takes <link> <target>"
    real_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" \
        || fail "${step}: cannot resolve SCENARIO_ROOT ${SCENARIO_ROOT}"
    [[ "${link}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "${step}: refused: the link ${link} is not under SCENARIO_ROOT ${SCENARIO_ROOT}"
    [[ "${target}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "${step}: refused: the target ${target} is not under SCENARIO_ROOT ${SCENARIO_ROOT}"
    [[ -L "${link}" ]] || fail "${step}: refused: ${link} is not a symlink"
    # The link's own directory, by real path (the link itself is not followed).
    real_dir="$(realpath -e -- "$(dirname -- "${link}")" 2> /dev/null)" \
        || fail "${step}: cannot resolve the directory of ${link}"
    [[ "${real_dir}" == "${real_root}" || "${real_dir}" == "${real_root}"/* ]] \
        || fail "${step}: refused: the link's directory resolves to ${real_dir}, which is not under SCENARIO_ROOT ${real_root}"
    [[ -e "${target}" ]] || fail "${step}: refused: the target ${target} does not exist"
    [[ -d "${target}" ]] || fail "${step}: refused: the target ${target} is not a directory"
    real_target="$(realpath -e -- "${target}" 2> /dev/null)" || fail "${step}: cannot resolve the target ${target}"
    [[ "${real_target}" == "${real_root}"/* ]] \
        || fail "${step}: refused: the target resolves to ${real_target}, which is not under SCENARIO_ROOT ${real_root}"
    tmp="${real_dir}/.scenario-repoint.$$.${RANDOM}"
    [[ ! -e "${tmp}" && ! -L "${tmp}" ]] || fail "${step}: ${tmp} already exists"
    ln -s -- "${real_target}" "${tmp}" || fail "${step}: could not make a new link beside ${link}"
    # One rename, so a reader never finds the link missing.
    mv -f -T -- "${tmp}" "${link}" || { rm -f -- "${tmp}"; fail "${step}: could not rename the new link over ${link}"; }
    [[ -L "${link}" ]] || fail "${step}: ${link} is no longer a symlink after the re-point"
    got="$(realpath -e -- "${link}" 2> /dev/null)" || fail "${step}: ${link} does not resolve after the re-point"
    [[ "${got}" == "${real_target}" ]] \
        || fail "${step}: ${link} resolves to ${got} after the re-point, not to ${real_target}"
}

# ---------------------------------------------------------------------------
# Store statements and the human's agent-director actions (fmk mode)
# ---------------------------------------------------------------------------

# _scenario_ad_tmux_setting <step> <key> <default>: print the scenario HOME's
# agent-director `[tmux] <key>` from $HOME/.config/agent-director/config.toml, or
# <default> when the file or the key is absent; fail when it is not a whole
# number.
_scenario_ad_tmux_setting() {
    local step="$1" key="$2" def="$3" file="${SCENARIO_AD_ROOT}/config.toml" v=""
    if [[ -f "${file}" ]]; then
        v="$(awk -v key="${key}" '
            /^[[:space:]]*\[/ {
                t = $0
                sub(/#.*/, "", t)
                gsub(/[[:space:]]/, "", t)
                intmux = (t == "[tmux]")
                next
            }
            intmux {
                line = $0
                sub(/^[[:space:]]+/, "", line)
                if (index(line, key) != 1) next
                rest = substr(line, length(key) + 1)
                if (rest !~ /^[[:space:]]*=/) next
                sub(/^[[:space:]]*=[[:space:]]*/, "", rest)
                sub(/[[:space:]]*(#.*)?$/, "", rest)
                print rest
                exit
            }
        ' "${file}")" || fail "${step}: could not read ${file}"
    fi
    if [[ -z "${v}" ]]; then
        printf '%s\n' "${def}"
        return 0
    fi
    [[ "${v}" =~ ^[0-9]+$ ]] || fail "${step}: ${file} sets [tmux] ${key} = ${v}, not a whole number"
    printf '%s\n' "$(( 10#${v} ))"
}

ad_store_mark_finished() {
    local id="${1:-}" state="${2:-}" step window before after sock pane created now ended ended_at rv out
    step="ad_store_mark_finished ${id} ${state}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    _scenario_check_instance_id "${step}" "${id}"
    [[ "${state}" == missing || "${state}" == ended ]] || fail "${step}: state '${state}' is neither missing nor ended"
    window="$(_scenario_ad_tmux_setting "${step}" stopping_window_seconds "${SCENARIO_AD_DEFAULT_STOPPING_WINDOW_S}")" \
        || exit 1
    before="$(_scenario_row_json "${step}" "${id}")" || exit 1
    sock="$(jq -r '.[0].tmux_socket // empty' <<< "${before}")"
    pane="$(jq -r '.[0].pane_id // empty' <<< "${before}")"
    rv="$(jq -r '.[0].row_version' <<< "${before}")"
    [[ "${rv}" =~ ^[0-9]+$ ]] || fail "${step}: the row's row_version reads '${rv}'"
    [[ "${pane}" =~ ^%[0-9]+$ ]] || fail "${step}: the row records no pane ('${pane}'), so its worker's session cannot be found"
    [[ "${sock}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "${step}: refused: the row's tmux socket '${sock}' is not under SCENARIO_ROOT"
    created="$("${SCENARIO_REAL_TMUX}" -S "${sock}" display-message -p -t "${pane}" '#{session_created}' 2> "${SCENARIO_ROOT}/harness-tmux.err")" \
        || fail "${step}: could not read the creation of pane ${pane}'s session on ${sock}: $(_scenario_tmux_err)"
    [[ "${created}" =~ ^[0-9]+$ ]] || fail "${step}: tmux gave session creation '${created}'"
    now="$(date +%s)"
    ended=$(( now - window ))
    (( ended > created )) \
        || fail "${step}: refused: the worker's session was created $(( now - created )) s ago, not more than the stopping window (${window} s): ended_at must lie at least the window ago and later, in whole seconds, than the session's creation"
    ended_at="$(date -u -d "@${ended}" '+%Y-%m-%d %H:%M:%S')" || fail "${step}: date could not format ${ended}"
    out="$(ad_store_edit "UPDATE spawns SET state = '${state}', ended_at = '${ended_at}', launch_started_at = NULL, row_version = row_version + 1 WHERE instance_id = '${id}' AND row_version = ${rv} RETURNING instance_id")" \
        || exit 1
    [[ "${out}" == "${id}" ]] || fail "${step}: the row's row_version is no longer ${rv}: agent-director wrote it in between, and the edit wrote nothing"
    after="$(_scenario_row_json "${step}" "${id}")" || exit 1
    _scenario_row_diff_check "${step}" "${before}" "${after}" \
        "{\"state\": \"${state}\", \"ended_at\": \"${ended_at}\", \"launch_started_at\": null, \"row_version\": $(( rv + 1 ))}"
    printf '%s\n' "${ended_at}"
}

ad_store_seed_pending() {
    local id="${1:-}" leftover="${2:-}" step before after rv token started out
    step="ad_store_seed_pending ${id}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_check_instance_id "${step}" "${id}"
    if [[ -n "${leftover}" ]]; then
        [[ "${leftover}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: leftover token '${leftover}' is not 16 lowercase hex characters"
    fi
    before="$(_scenario_row_json "${step}" "${id}")" || exit 1
    rv="$(jq -r '.[0].row_version' <<< "${before}")"
    [[ "${rv}" =~ ^[0-9]+$ ]] || fail "${step}: the row's row_version reads '${rv}'"
    token="$(ad_new_token "${id}" ${leftover:+"${leftover}"})" || exit 1
    started="$(date +%s%3N)"
    [[ "${started}" =~ ^[0-9]+$ ]] || fail "${step}: date gave '${started}' milliseconds"
    out="$(ad_store_edit "UPDATE spawns SET state = 'pending', launch_started_at = ${started}, launch_token = '${token}', ended_at = NULL, pid = NULL, proc_starttime = NULL, tmux_server_pid = NULL, tmux_server_started = NULL, tmux_server_starttime = NULL, pane_id = NULL, pane_pid = NULL, pane_starttime = NULL, row_version = row_version + 1 WHERE instance_id = '${id}' AND row_version = ${rv} RETURNING instance_id")" \
        || exit 1
    [[ "${out}" == "${id}" ]] || fail "${step}: the row's row_version is no longer ${rv}: agent-director wrote it in between, and the edit wrote nothing"
    after="$(_scenario_row_json "${step}" "${id}")" || exit 1
    _scenario_row_diff_check "${step}" "${before}" "${after}" \
        "{\"state\": \"pending\", \"launch_started_at\": ${started}, \"launch_token\": \"${token}\", \"ended_at\": null, \"pid\": null, \"proc_starttime\": null, \"tmux_server_pid\": null, \"tmux_server_started\": null, \"tmux_server_starttime\": null, \"pane_id\": null, \"pane_pid\": null, \"pane_starttime\": null, \"row_version\": $(( rv + 1 ))}"
    ad_capture_retry status --instance-id "${id}"
    [[ "${AD_RC}" == 0 ]] \
        || fail "${step}: the harness status read exited ${AD_RC}: $(tr '\n' ' ' < "${AD_ERR}")"
    jq -e 'type == "object" and .state == "pending" and has("launch_started_at")' "${AD_OUT}" > /dev/null 2>&1 \
        || fail "${step}: after the edit the row does not read pending with a launch start: $(tr '\n' ' ' < "${AD_OUT}")"
    printf '%s\n' "${token}"
}

ad_store_unusable_name() {
    local id="${1:-}" name="${2:-}" step before after state rv out
    step="ad_store_unusable_name ${id} ${name}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_check_instance_id "${step}" "${id}"
    [[ "${name}" == *.* && "${name}" =~ ^[A-Za-z0-9._-]+$ ]] \
        || fail "${step}: name '${name}' holds no '.', or a character other than letters, digits and ._-"
    before="$(_scenario_row_json "${step}" "${id}")" || exit 1
    state="$(jq -r '.[0].state' <<< "${before}")"
    rv="$(jq -r '.[0].row_version' <<< "${before}")"
    [[ "${state}" == ended || "${state}" == missing ]] \
        || fail "${step}: refused: the row reads ${state}, not a finished state (ended or missing)"
    [[ "${rv}" =~ ^[0-9]+$ ]] || fail "${step}: the row's row_version reads '${rv}'"
    out="$(ad_store_edit "UPDATE spawns SET tmux_session_name = '${name}' WHERE instance_id = '${id}' AND state IN ('ended', 'missing') AND row_version = ${rv} RETURNING instance_id")" \
        || exit 1
    [[ "${out}" == "${id}" ]] || fail "${step}: the row changed under the edit (no longer finished at row_version ${rv}), and the edit wrote nothing"
    after="$(_scenario_row_json "${step}" "${id}")" || exit 1
    _scenario_row_diff_check "${step}" "${before}" "${after}" "{\"tmux_session_name\": \"${name}\"}"
}

# _scenario_finished_kill_words: succeed when _L_WORDS is a finished-row
# kill: agent-director-admin's `kill-finished`, or a `kill` carrying
# --include-finished (`-` or `--`, with or without `=<value>`), the flag's
# spelling before agent-director moved that kill to agent-director-admin.
_scenario_finished_kill_words() {
    local a
    _scenario_ad_verb
    [[ "${_L_VERB}" == kill-finished ]] && return 0
    [[ "${_L_VERB}" == kill ]] || return 1
    for a in ${_L_ARGS[@]+"${_L_ARGS[@]}"}; do
        [[ "${a}" =~ ^--?include-finished(=.*)?$ ]] && return 0
    done
    return 1
}

# _scenario_finished_kill_lines: print how many `call` lines of the
# agent-director shim's log are a finished-row kill.
_scenario_finished_kill_lines() {
    local lines=() i n=0
    _scenario_read_log "_scenario_finished_kill_lines" "${SCENARIO_AD_SHIM_LOG}" lines
    for i in "${!lines[@]}"; do
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_decode_words
        _scenario_finished_kill_words && n=$(( n + 1 ))
    done
    printf '%s\n' "${n}"
}

ad_kill_include_finished() {
    local id="${1:-}" step before
    step="ad_kill_include_finished ${id}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_check_instance_id "${step}" "${id}"
    check_ad_admin_shim "${step}"
    before="$(_scenario_finished_kill_lines)"
    # ad_admin_capture runs agent-director-admin as a direct child of this
    # shell: the scenario's own shell, or the subshell of it this is called in.
    ad_admin_capture kill-finished --instance-id "${id}"
    AD_KILL_OUT="${AD_OUT}"
    AD_KILL_ERR="${AD_ERR}"
    AD_KILL_RC="${AD_RC}"
    if (( AD_KILL_RC != 0 )); then
        sed 's/^/  | /' "${AD_KILL_OUT}" "${AD_KILL_ERR}" >&2
        fail "${step}: agent-director-admin kill-finished exited ${AD_KILL_RC}"
    fi
    jq -e 'type == "object" and has("kill_sent")' "${AD_KILL_OUT}" > /dev/null 2>&1 \
        || fail "${step}: agent-director-admin kill-finished printed no result holding kill_sent: $(tr '\n' ' ' < "${AD_KILL_OUT}")"
    (( $(_scenario_finished_kill_lines) > before )) \
        || fail "${step}: the agent-director shim's log holds no new kill-finished call line"
    cat -- "${AD_KILL_OUT}"
}

# AD's Linux StartTime semantics, with only stat metadata retained for a
# timeout report. Read the whole file: comm may contain ')' and newlines.
# An absent/unmounted proc root or an unreadable/malformed stat is unknown.
_scenario_delete_proc_snapshot() {
    local pid="$1" root="${2:-/proc}" stat tail
    local -a fields=()
    _SCENARIO_DELETE_OBS_KNOWN=0 _SCENARIO_DELETE_OBS_ALIVE=0
    _SCENARIO_DELETE_OBS_START=unknown _SCENARIO_DELETE_OBS_STATE=unknown
    _SCENARIO_DELETE_OBS_COMM=unknown _SCENARIO_DELETE_OBS_PPID=unknown
    _SCENARIO_DELETE_OBS_PGID=unknown _SCENARIO_DELETE_OBS_SID=unknown
    [[ "${pid}" =~ ^[1-9][0-9]*$ ]] || return 0
    if ! { stat="$(< "${root}/${pid}/stat")"; } 2> /dev/null; then
        if [[ -r "${root}" && -x "${root}" && -d "${root}/self" && ! -e "${root}/${pid}" && ! -L "${root}/${pid}" ]]; then
            _SCENARIO_DELETE_OBS_KNOWN=1
            _SCENARIO_DELETE_OBS_STATE=absent
        fi
        return 0
    fi
    tail="${stat##*)}"
    [[ "${tail}" != "${stat}" ]] || return 0
    IFS=$' \t\n' read -r -a fields <<< "${tail}"
    (( ${#fields[@]} >= 20 )) || return 0
    # AD validates state and PPID, and keeps field 22 verbatim. Diagnostic
    # PGID/SID fields must not add a stricter exit-judgement condition.
    [[ "${fields[0]}" =~ ^[A-Za-z]$ && "${fields[1]}" =~ ^[+-]?[0-9]+$ ]] || return 0
    _SCENARIO_DELETE_OBS_COMM="${stat%"${tail}"}"
    _SCENARIO_DELETE_OBS_COMM="${_SCENARIO_DELETE_OBS_COMM#* (}"
    _SCENARIO_DELETE_OBS_COMM="${_SCENARIO_DELETE_OBS_COMM%')'}"
    _SCENARIO_DELETE_OBS_START="${fields[19]}" _SCENARIO_DELETE_OBS_STATE="${fields[0]}"
    _SCENARIO_DELETE_OBS_PPID="${fields[1]}" _SCENARIO_DELETE_OBS_PGID="${fields[2]}" _SCENARIO_DELETE_OBS_SID="${fields[3]}"
    _SCENARIO_DELETE_OBS_KNOWN=1
    [[ "${fields[0]}" == Z || "${fields[0]}" == X ]] || _SCENARIO_DELETE_OBS_ALIVE=1
    return 0
}

# Match AD JudgeProcess: known death precedes the recorded-start check;
# nonempty starts are opaque identities (including AD's "unrecorded").
# A foreign/unknown namespace or unreadable identity is never exit proof.
_scenario_delete_pid_exited() {
    local pid="$1" start="$2" namespace="${3:-}" ours
    _scenario_delete_proc_snapshot "${pid}"
    _SCENARIO_DELETE_NS_MATCH=not_recorded
    [[ "${pid}" =~ ^[1-9][0-9]*$ ]] || return 1
    if [[ -n "${namespace}" ]]; then
        _SCENARIO_DELETE_NS_MATCH=unknown
        ours="$(readlink /proc/self/ns/pid 2> /dev/null)" || return 1
        _SCENARIO_DELETE_NS_MATCH=mismatch
        [[ "${ours}" == "${namespace}" ]] || return 1
        _SCENARIO_DELETE_NS_MATCH=match
    fi
    (( _SCENARIO_DELETE_OBS_KNOWN )) || return 1
    (( _SCENARIO_DELETE_OBS_ALIVE )) || return 0
    [[ -n "${start}" && "${_SCENARIO_DELETE_OBS_START}" != "${start}" ]]
}

# Refresh the exit scope on every poll, including AD's registered issuers
# for every published Launch of a covered conversation. No store writes.
_scenario_delete_processes_exited() {
    local id="$1" coverage="$2" pane_pid="${3:-}" pane_start="${4:-}" step query rows fields pid start namespace source diagnostic
    step="scenario 25 process exit ${id}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_check_instance_id "${step}" "${id}"
    query="SELECT pid, COALESCE(proc_starttime, '') AS start_time, '' AS pid_namespace, 'row pid' AS source FROM spawns WHERE instance_id = '${id}' AND pid IS NOT NULL
        UNION ALL SELECT pane_pid, COALESCE(pane_starttime, ''), '', 'row pane_pid' FROM spawns WHERE instance_id = '${id}' AND pane_pid IS NOT NULL"
    if [[ "${coverage}" == covered ]]; then
        query+=" UNION ALL SELECT p.pid, p.start_time, COALESCE(p.pid_namespace, ''), 'launch ' || l.launch_id || ' role ' || p.role FROM busy_send_launch_processes p
            JOIN busy_send_launches l ON l.launch_id = p.launch_id JOIN spawns s ON s.busy_conversation_id = l.conversation_id
            WHERE s.instance_id = '${id}' AND l.instance_id = s.instance_id
                AND l.phase IN ('current', 'superseded') AND (l.phase = 'current' OR l.end_cause IS NOT 'candidate_replaced')"
    fi
    rows="$(_scenario_store_read "${step}" "${query}" json)" || exit 1
    fields="$(jq -er 'if type == "array" then map([(.pid | tostring), .start_time, .pid_namespace, .source] | @tsv) | join("\n") else error("invalid process scope") end' <<< "${rows:-[]}")" \
        || fail "${step}: could not read the owned process identities"
    # Non-whitespace IFS preserves empty start/namespace columns; @tsv escapes
    # embedded delimiters. Keep duplicate PIDs with their distinct sources.
    fields="${fields//$'\t'/$'\x1f'}"
    if [[ -n "${pane_pid}" ]]; then
        fields+=$'\n'"${pane_pid}"$'\x1f'"${pane_start}"$'\x1f'$'\x1f''captured pane'
    fi
    _SCENARIO_DELETE_BLOCKERS=()
    while IFS=$'\x1f' read -r pid start namespace source; do
        [[ -n "${pid}" ]] || continue
        if ! _scenario_delete_pid_exited "${pid}" "${start}" "${namespace}"; then
            diagnostic="$(jq -cn --arg source "${source}" --arg pid "${pid}" \
                --arg recorded_start "${start}" --arg observed_start "${_SCENARIO_DELETE_OBS_START}" \
                --arg state "${_SCENARIO_DELETE_OBS_STATE}" --arg comm "${_SCENARIO_DELETE_OBS_COMM}" \
                --arg ppid "${_SCENARIO_DELETE_OBS_PPID}" --arg pgid "${_SCENARIO_DELETE_OBS_PGID}" --arg sid "${_SCENARIO_DELETE_OBS_SID}" \
                --arg namespace_match "${_SCENARIO_DELETE_NS_MATCH}" \
                '{source:$source,pid:$pid,recorded_start:$recorded_start,observed_start:$observed_start,state:$state,comm:$comm,ppid:$ppid,pgid:$pgid,sid:$sid,namespace_match:$namespace_match}')" \
                || fail "${step}: could not encode the blocking process metadata"
            _SCENARIO_DELETE_BLOCKERS+=("${diagnostic}")
        fi
    done <<< "${fields}"
    (( ${#_SCENARIO_DELETE_BLOCKERS[@]} == 0 ))
}

# A successful display-message/show-options is not existence proof on tmux
# 3.2a. A listing contains only existing panes; a stopped server has none.
# Return 0 with the unique matching record, 1 for gone, and fail on errors.
_scenario_delete_find_pane() {
    local step="$1" pane="$2" out line listed_pane rest error rc count=0
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    _SCENARIO_DELETE_PANE=""
    if out="$(_scenario_tmux list-panes -a -F '#{pane_id} #{pane_pid} #{@ad_pane}')"; then
        while IFS= read -r line; do
            read -r listed_pane rest <<< "${line}"
            [[ "${listed_pane}" == "${pane}" ]] || continue
            count=$((count + 1))
            _SCENARIO_DELETE_PANE="${line}"
        done <<< "${out}"
        (( count <= 1 )) || fail "${step}: multiple listing records for pane ${pane}"
        (( count == 1 ))
    else
        rc=$?
        error="$(_scenario_tmux_err)"
        if (( rc == 1 )) && [[ "${error}" == 'no server running on '* ]]; then return 1; fi
        fail "${step}: could not list the scenario's panes: ${error}"
    fi
}

# The process identity authorizes this operator action. Labels still veto a
# foreign owner/pane; missing labels or a changed launch token are evidence
# to print, not a reason to strand this identity-verified scenario worker.
_scenario_delete_check_labels() {
    local step="$1" id="$2" store="$3" token="$4" sid="$5" pane="$6" owner="$7" pane_label="$8" diagnostic label_sid label_id label_store
    if [[ "${owner}" != "ad1 ${token} ${sid} ${id} ${store}" || "${pane_label}" != "${token} ${pane}" ]]; then
        diagnostic="$(jq -cn --arg expected_owner "ad1 ${token} ${sid} ${id} ${store}" --arg owner "${owner}" \
            --arg expected_pane_label "${token} ${pane}" --arg pane_label "${pane_label}" \
            '{expected_owner:$expected_owner,owner:$owner,expected_pane_label:$expected_pane_label,pane_label:$pane_label}')" \
            || fail "${step}: could not encode the label diagnostic"
        printf '%s: label difference: %s\n' "${step}" "${diagnostic}"
    fi
    if [[ "${owner}" =~ ^ad1\ ([0-9a-f]{16})\ (\$[0-9]+)\ (.+)\ ([0-9a-f]{16})$ ]]; then
        label_sid="${BASH_REMATCH[2]}" label_id="${BASH_REMATCH[3]}" label_store="${BASH_REMATCH[4]}"
        if [[ "${label_sid}" == "${sid}" && ! "${label_id}" =~ [[:cntrl:]] ]]; then
            [[ "${label_id}" == "${id}" && "${label_store}" == "${store}" ]] \
                || fail "${step}: foreign instance or store owns the identity-matched session"
        fi
    fi
    if [[ "${pane_label}" =~ (^|[[:space:]])(%[0-9]+)$ ]]; then
        [[ "${BASH_REMATCH[2]}" == "${pane}" ]] || fail "${step}: foreign pane named by @ad_pane"
    fi
}

ad_delete_unusable_row() {
    local id="${1:-}" step name n token store panes sid owner pane="" pane_pid="" pane_start="" phase before coverage found="" got session_ended=no
    local recorded_pane recorded_pid recorded_start listed_pane listed_pid pane_label matched_label identity count=0 diagnostic error rc
    local -a listing=()
    step="ad_delete_unusable_row ${id}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_check_instance_id "${step}" "${id}"
    name="$(_scenario_store_read "${step}" "SELECT tmux_session_name FROM spawns WHERE instance_id = '${id}'")" \
        || exit 1
    [[ -n "${name}" ]] || fail "${step}: no row has instance id ${id}"
    # The one delete the harness makes: scenario 25's removal of the row
    # whose recorded name ad_store_unusable_name made unusable.
    [[ "${name}" == *.* ]] \
        || fail "${step}: refused: the row's recorded session name '${name}' holds no '.'; this step removes only the row scenario 25 made unusable"
    _scenario_tmux_check "${step}"
    check_ad_admin_shim "${step}"
    ad_capture_retry get --instance-id "${id}"
    (( AD_RC == 0 )) || fail "${step}: could not read AD's reported coverage"
    coverage="$(jq -er '.busy_send // "not_covered" | select(. == "covered" or . == "not_covered")' "${AD_OUT}")" \
        || fail "${step}: AD reported invalid coverage"
    token="$(_scenario_store_read "${step}" "SELECT launch_token FROM spawns WHERE instance_id = '${id}'")" || exit 1
    [[ "${token}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: no valid launch token"
    store="$(ad_store_id)" || exit 1
    identity="$(_scenario_store_read "${step}" "SELECT pane_id, pane_pid, COALESCE(pane_starttime, '') AS pane_starttime FROM spawns WHERE instance_id = '${id}'" json)" || exit 1
    got="$(jq -er 'select(type == "array" and length == 1) | .[0] | [(.pane_id // ""), (.pane_pid // "" | tostring), .pane_starttime] | @tsv' <<< "${identity}")" \
        || fail "${step}: could not read the recorded worker identity"
    got="${got//$'\t'/$'\x1f'}"
    IFS=$'\x1f' read -r recorded_pane recorded_pid recorded_start <<< "${got}"
    if ! _scenario_delete_pid_exited "${recorded_pid}" "${recorded_start}"; then
        panes="$(_scenario_tmux list-panes -a -F '#{session_id} #{pane_id} #{pane_pid} #{@ad_pane}')" \
            || fail "${step}: could not list the scenario's panes: $(_scenario_tmux_err)"
        while read -r sid listed_pane listed_pid pane_label; do
            [[ -n "${sid}" ]] || continue
            [[ "${sid}" =~ ^\$[0-9]+$ ]] || fail "${step}: invalid session id in the pane listing"
            # Read this session's option directly, avoiding format option shadowing.
            owner="$(_scenario_tmux show-options -qv -t "${sid}" @ad_owner)" \
                || fail "${step}: could not read the session's owner label"
            diagnostic="$(jq -cn --arg session_id "${sid}" --arg pane_id "${listed_pane}" --arg pane_pid "${listed_pid}" \
                --arg pane_label "${pane_label}" --arg owner "${owner}" \
                '{session_id:$session_id,pane_id:$pane_id,pane_pid:$pane_pid,pane_label:$pane_label,owner:$owner}')" \
                || fail "${step}: could not encode the pane listing"
            listing+=("${diagnostic}")
            [[ "${listed_pane}" == "${recorded_pane}" && "${listed_pid}" == "${recorded_pid}" \
                && "${listed_pane}" =~ ^%[0-9]+$ && "${listed_pid}" =~ ^[1-9][0-9]*$ && -n "${recorded_start}" ]] || continue
            [[ "$(_scenario_proc_starttime "${listed_pid}")" == "${recorded_start}" ]] || continue
            count=$((count + 1))
            found="${sid}" pane="${listed_pane}" pane_pid="${listed_pid}" pane_start="${recorded_start}" matched_label="${pane_label}"
        done <<< "${panes}"
        if (( count != 1 )); then
            printf '  scenario pane: %s\n' "${listing[@]}"
            fail "${step}: identity-matched session count ${count}, expected exactly one for ${recorded_pane}/${recorded_pid}/${recorded_start}"
        fi
        owner="$(_scenario_tmux show-options -qv -t "${found}" @ad_owner)" || fail "${step}: could not read the matched session's owner"
        matched_label="$(_scenario_tmux show-options -p -qv -t "${pane}" @ad_pane)" || fail "${step}: could not read the matched pane's label"
        _scenario_delete_check_labels "${step}" "${id}" "${store}" "${token}" "${found}" "${pane}" "${owner}" "${matched_label}"
    fi
    # Keep one audited delete site for both the covered/live refusal control
    # and the final removal. Never probe an uncovered row with a live delete.
    for phase in refusal remove; do
        if [[ "${phase}" == refusal ]]; then
            [[ "${coverage}" == covered && -n "${found}" ]] || continue
            if _scenario_delete_pid_exited "${pane_pid}" "${pane_start}"; then continue; fi
            before="$(_scenario_row_json "${step}" "${id}")" || exit 1
        else
            if [[ -n "${found}" ]]; then
                if _scenario_delete_find_pane "${step} pre-stop" "${pane}"; then
                    read -r listed_pane listed_pid pane_label <<< "${_SCENARIO_DELETE_PANE}"
                    [[ "${listed_pane}" == "${pane}" && "${listed_pid}" == "${pane_pid}" && "$(_scenario_proc_starttime "${listed_pid}")" == "${pane_start}" ]] \
                        || fail "${step}: worker process identity changed before ending its session"
                    # Pane and session existence are separate: a shared pane
                    # can remain after the worker's own session has ended.
                    if _scenario_tmux has-session -t "${found}"; then
                        owner="$(_scenario_tmux show-options -qv -t "${found}" @ad_owner)" || fail "${step}: could not recheck the session's owner"
                        pane_label="$(_scenario_tmux show-options -p -qv -t "${pane}" @ad_pane)" || fail "${step}: could not recheck the pane's label"
                        _scenario_delete_check_labels "${step}" "${id}" "${store}" "${token}" "${found}" "${pane}" "${owner}" "${pane_label}"
                        end_session "${found}"
                        session_ended=yes
                    else
                        rc=$?
                        error="$(_scenario_tmux_err)"
                        (( rc == 1 )) && [[ "${error}" == "can't find session: ${found}"* || "${error}" == 'no server running on '* ]] \
                            || fail "${step}: could not check the worker's session: ${error}"
                        session_ended=already_gone
                        printf '%s: session %s already gone before stop; checking process exit\n' "${step}" "${found}"
                    fi
                    # A shared window can survive its session under a viewer.
                    # Select by pane id, never by that viewer's session id.
                    if _scenario_delete_find_pane "${step} surviving pane" "${pane}"; then
                        read -r listed_pane listed_pid pane_label <<< "${_SCENARIO_DELETE_PANE}"
                        [[ "${listed_pane}" == "${pane}" && "${listed_pid}" == "${pane_pid}" && "$(_scenario_proc_starttime "${listed_pid}")" == "${pane_start}" ]] \
                            || fail "${step}: surviving pane process identity changed"
                        pane_label="$(_scenario_tmux show-options -p -qv -t "${pane}" @ad_pane)" || fail "${step}: could not read the surviving pane's label"
                        _scenario_delete_check_labels "${step}" "${id}" "${store}" "${token}" "${found}" "${pane}" "${owner}" "${pane_label}"
                        _scenario_tmux kill-pane -t "${pane}" || fail "${step}: could not end the owned shared pane"
                    fi
                else
                    session_ended=already_gone
                    printf '%s: pane %s already gone before stop; checking process exit\n' "${step}" "${pane}"
                fi
            fi
            _scenario_check_timeout "${SCENARIO_WORKER_END_S}" "${step}"
            if ! _scenario_poll_until "${SCENARIO_WORKER_END_S}" _scenario_delete_processes_exited "${id}" "${coverage}" "${pane_pid}" "${pane_start}"; then
                printf '%s: labelled_session=%s session_ended=%s\n' "${step}" "${found:-not_found}" "${session_ended}"
                printf '  blocking process: %s\n' "${_SCENARIO_DELETE_BLOCKERS[@]}"
                fail "${step}: owned processes did not exit or could not be verified (not within ${SCENARIO_WORKER_END_S}s)"
            fi
        fi
        ad_admin_capture delete --instance-id "${id}"
        if (( AD_RC != 0 )); then
            sed 's/^/  | /' "${AD_OUT}" "${AD_ERR}" >&2
            fail "${step}: agent-director-admin delete exited ${AD_RC}"
        fi
        if [[ "${phase}" == refusal ]]; then
            jq -e --arg id "${id}" '.results[$id] == "ErrSpawnNotDeletable"' "${AD_OUT}" > /dev/null 2>&1 \
                || fail "${step}: live covered delete did not report ErrSpawnNotDeletable"
            [[ "$(_scenario_row_json "${step}" "${id}")" == "${before}" ]] || fail "${step}: refused delete changed the row"
        else
            jq -e --arg id "${id}" '.results[$id] == "ok"' "${AD_OUT}" > /dev/null 2>&1 \
                || fail "${step}: agent-director-admin delete did not report ${id} ok: $(tr '\n' ' ' < "${AD_OUT}")"
        fi
    done
    n="$(_scenario_store_read "${step}" "SELECT count(*) FROM spawns WHERE instance_id = '${id}'")" || exit 1
    [[ "${n}" == 0 ]] || fail "${step}: the row is still in the store after delete: $(tr '\n' ' ' < "${AD_OUT}")"
}

# ---------------------------------------------------------------------------
# The find-missing loop (fmk mode)
# ---------------------------------------------------------------------------

# _scenario_find_missing_loop <dir> <interval-s>: the loop's body, run in a
# background subshell of the scenario's shell: `find-missing` through the
# harness call, its log line and output, then the interval, until SIGTERM.
# The TERM trap only sets a flag and wakes the interval's sleep: bash runs it
# once a `find-missing` in flight has returned, and that run still writes its
# log line before the loop leaves, so no run's line is lost and a later loop
# numbers its runs after it.
_scenario_find_missing_loop() {
    local dir="$1" interval="$2" n rc start end sleeper="" stopping=0
    trap 'stopping=1; [[ -z "${sleeper}" ]] || kill "${sleeper}" 2> /dev/null' TERM
    n="$(grep -c '^run ' "${dir}/loop.log" 2> /dev/null)" || true
    n="${n:-0}"
    while (( ! stopping )); do
        n=$(( n + 1 ))
        rc=0
        start="${EPOCHREALTIME/,/.}"
        ad find-missing > "${dir}/run.${n}.out" 2> "${dir}/run.${n}.err" || rc=$?
        end="${EPOCHREALTIME/,/.}"
        {
            printf 'run %d\tstart %s\tend %s\texit %d\n' "${n}" "${start}" "${end}" "${rc}"
            sed 's/^/  out| /' "${dir}/run.${n}.out"
            sed 's/^/  err| /' "${dir}/run.${n}.err"
        } >> "${dir}/loop.log"
        (( ! stopping )) || break
        sleep "${interval}" &
        sleeper=$!
        if (( stopping )); then
            kill "${sleeper}" 2> /dev/null || true
        else
            wait "${sleeper}" || true
        fi
        sleeper=""
    done
    exit 0
}

run_find_missing_loop() {
    local interval="${1:-${SCENARIO_FIND_MISSING_INTERVAL_S}}" step dir
    step="run_find_missing_loop ${interval}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    [[ "${interval}" =~ ^[1-9][0-9]*$ ]] || fail "${step}: interval '${interval}' is not a whole number of seconds above 0"
    if [[ -n "${_SCENARIO_FM_LOOP_PID}" ]] && pid_alive "${_SCENARIO_FM_LOOP_PID}"; then
        fail "${step}: the find-missing loop already runs (PID ${_SCENARIO_FM_LOOP_PID})"
    fi
    dir="${SCENARIO_ROOT}/find-missing-loop"
    mkdir -p "${dir}" || fail "${step}: could not create ${dir}"
    FIND_MISSING_LOOP_LOG="${dir}/loop.log"
    : >> "${FIND_MISSING_LOOP_LOG}" || fail "${step}: could not create ${FIND_MISSING_LOOP_LOG}"
    FIND_MISSING_LOOP_INTERVAL_S="${interval}"
    ( _scenario_find_missing_loop "${dir}" "${interval}" ) < /dev/null &
    _SCENARIO_FM_LOOP_PID=$!
    # shellcheck disable=SC2034 # read by the scripts that source this file
    FIND_MISSING_LOOP_PID="${_SCENARIO_FM_LOOP_PID}"
    track_pid "${_SCENARIO_FM_LOOP_PID}"
}

stop_find_missing_loop() {
    local timeout_s="${1:-30}" step="stop_find_missing_loop" pid
    require_ci_image "${step}"
    require_scenario_home "${step}"
    pid="${_SCENARIO_FM_LOOP_PID}"
    [[ -n "${pid}" ]] || fail "${step}: no find-missing loop was started"
    stop_tracked_pid "${pid}" "${timeout_s}" "${step}: the loop (PID ${pid}) did not end on SIGTERM"
    wait "${pid}" 2> /dev/null || true
    _SCENARIO_FM_LOOP_PID=""
}

find_missing_loop_runs() {
    local n
    require_ci_image "find_missing_loop_runs"
    require_scenario_home "find_missing_loop_runs"
    n="$(grep -c '^run ' "${SCENARIO_ROOT}/find-missing-loop/loop.log" 2> /dev/null)" || true
    printf '%s\n' "${n:-0}"
}

# True once the loop's log holds <want> runs, or the loop no longer runs.
_scenario_fm_progress() {
    (( $(find_missing_loop_runs) >= $1 )) || ! pid_alive "${_SCENARIO_FM_LOOP_PID}"
}

wait_find_missing_runs() {
    local more="${1:-}" timeout_s="${2:-}" step base want got
    step="wait_find_missing_runs ${more}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ "${more}" =~ ^[1-9][0-9]*$ ]] || fail "${step}: '${more}' is not a whole number of runs above 0"
    [[ -n "${_SCENARIO_FM_LOOP_PID}" ]] && pid_alive "${_SCENARIO_FM_LOOP_PID}" \
        || fail "${step}: the find-missing loop is not running"
    timeout_s="${timeout_s:-$(( more * FIND_MISSING_LOOP_INTERVAL_S + 60 ))}"
    _scenario_check_timeout "${timeout_s}" "${step}"
    base="$(find_missing_loop_runs)"
    want=$(( base + more ))
    _scenario_poll_until "${timeout_s}" _scenario_fm_progress "${want}" || true
    got="$(find_missing_loop_runs)"
    (( got >= want )) && return 0
    pid_alive "${_SCENARIO_FM_LOOP_PID}" \
        || fail "${step}: the find-missing loop stopped after ${got} run(s), before ${want}"
    fail "${step}: the loop's log holds ${got} run(s), not ${want}, after ${timeout_s}s"
}

# ---------------------------------------------------------------------------
# The 0.10.0 seeders (fmk mode)
# ---------------------------------------------------------------------------

# _scenario_require_010 <step>: refuse unless the binary behind the shim,
# run by its own name (no shim line), reports 0.10.0, no install_ad_release
# has run in this shell, and the store, if any, has no store_meta table (the
# release's install has not migrated it).
# Deliberate pre-0.12 contract: version and schema checks precede legacy spawn calls.
_scenario_require_010() {
    local step="$1" real="${SCENARIO_AD_ROOT}/bin/agent-director.real" out ver n
    (( _SCENARIO_INSTALL_COUNT == 0 )) \
        || fail "${step}: refused: the release's install.sh has run in this HOME (${_SCENARIO_INSTALL_COUNT} run(s)); the 0.10.0 seeders run before it"
    check_ad_shim "${step}"
    out="$("${real}" version 2>&1)" || fail "${step}: the binary behind the shim (${real}) failed its version call: ${out//$'\n'/ }"
    ver="$(jq -r '.version // empty' <<< "${out}" 2> /dev/null)" || ver=""
    [[ "${ver}" == "${SCENARIO_AD_010_VERSION}" ]] \
        || fail "${step}: refused: the binary behind the shim reports version '${ver}', not ${SCENARIO_AD_010_VERSION}"
    if [[ -f "${SCENARIO_AD_ROOT}/state.db" ]]; then
        n="$(_scenario_store_read "${step}" "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'store_meta'")" \
            || exit 1
        [[ "${n}" == 0 ]] \
            || fail "${step}: refused: the store has a store_meta table, so the release's install has migrated it"
        # Deliberate pre-0.12 schema guard before any spawn, even for an
        # unmarked migrated store or an incorrect empty fixture.
        n="$(_scenario_store_read "${step}" "SELECT count(*) FROM pragma_table_info('spawns') WHERE name = 'claude_instance_id'")" || exit 1
        [[ "${n}" == 1 ]] || fail "${step}: refused: the store lacks the pre-0.12 claude_instance_id column"
    fi
}

# _scenario_stub_mode_of <dir>: print the stub mode last selected for <dir>
# (by its real path), or nothing when none was.
_scenario_stub_mode_of() {
    local real file="${SCENARIO_BIN}/${SCENARIO_STUB_MODES_NAME}" mode path last=""
    real="$(realpath -e -- "$1" 2> /dev/null)" || return 0
    [[ -f "${file}" ]] || return 0
    while IFS=$'\t' read -r mode path; do
        [[ "${path}" == "${real}" ]] && last="${mode}"
    done < "${file}"
    printf '%s\n' "${last}"
}

# Deliberate pre-0.12 store contract: only the guarded 0.10 seeder calls this.
# True once the row's state is one other than `pending`.
_scenario_row_left_pending() {
    local state
    state="$(_scenario_store_read "$1" "SELECT state FROM spawns WHERE claude_instance_id = '$2'")" || exit 1
    [[ -n "${state}" && "${state}" != pending ]]
}

# Deliberate pre-0.12 argv and SQL: this helper drives real 0.10, guarded below.
seed_010_row() {
    local id="${1:-}" name="${2:-}" dir="${3:-}" step mode label args=() out sid pane ppid argv=() a is_stub=0 state
    step="seed_010_row ${id}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    _scenario_require_010 "${step}"
    (( $# >= 3 )) || fail "${step}: takes <instance-id> <session-name> <dir> [<key>=<value>...]"
    shift 3
    _scenario_check_instance_id "${step}" "${id}"
    [[ -n "${name}" && "${name}" != *[.:#[:cntrl:]]* && ${#name} -le 64 ]] \
        || fail "${step}: session name '${name}' is empty, longer than 64 bytes or holds '.', ':', '#' or a control character"
    [[ "${dir}" == /* && -d "${dir}" ]] || fail "${step}: working directory '${dir}' is not an absolute path to a directory"
    for label in "$@"; do
        [[ "${label}" =~ ^[^=]+= ]] || fail "${step}: label '${label}' is not <key>=<value>"
        args+=(--label "${label}")
    done
    if _scenario_tmux has-session -t "=${name}"; then
        fail "${step}: a session named ${name} already exists"
    fi
    mode="$(_scenario_stub_mode_of "${dir}")"
    if [[ -z "${mode}" ]]; then
        stub_mode "${dir}" "${STUB_MODE_AT_ONCE}"
        mode="${STUB_MODE_AT_ONCE}"
    fi
    ad_capture spawn --cwd "${dir}" --claude-instance-id "${id}" --tmux-session-name "${name}" \
        ${args[@]+"${args[@]}"}
    if (( AD_RC != 0 )); then
        sed 's/^/  | /' "${AD_OUT}" "${AD_ERR}" >&2
        fail "${step}: 0.10.0's spawn exited ${AD_RC}"
    fi
    out="$(_scenario_tmux display-message -p -t "=${name}:" '#{session_id} #{pane_id} #{pane_pid}')" \
        || fail "${step}: no session ${name} on the scenario's tmux server after the spawn: $(_scenario_tmux_err)"
    read -r sid pane ppid <<< "${out}"
    [[ "${sid}" =~ ^\$[0-9]+$ && "${pane}" =~ ^%[0-9]+$ && "${ppid}" =~ ^[0-9]+$ ]] \
        || fail "${step}: tmux read '${out}' for session ${name}"
    mapfile -d '' -t argv 2> /dev/null < "/proc/${ppid}/cmdline" || true
    for a in ${argv[@]+"${argv[@]}"}; do
        [[ "${a}" == "${SCENARIO_BIN}/claude" ]] && is_stub=1
    done
    (( is_stub )) || fail "${step}: the session's pane process ${ppid} is not the stub ${SCENARIO_BIN}/claude"
    if [[ "${mode}" == "${STUB_MODE_AT_ONCE}" ]]; then
        wait_until "${SCENARIO_SEED_REPORT_S}" "${step}: the row never reported in" \
            _scenario_row_left_pending "${step}" "${id}"
        state="$(_scenario_store_read "${step}" "SELECT state FROM spawns WHERE claude_instance_id = '${id}'")" || exit 1
        case "${state}" in
            waiting | working | ask_user | check_permission) ;;
            *) fail "${step}: the row reads ${state} after its worker reported in, not a live state" ;;
        esac
    fi
    SEEDED_SESSION_ID="${sid}"
    SEEDED_PANE_ID="${pane}"
    printf '%s %s %s %s\n' "${id}" "${name}" "${sid}" "${pane}"
}

# _scenario_normalize_channel_name <step> <name>: the published pre-persona
# package's normalizeChannelName (its src/config.ts): lowercased, every run
# of characters other than a-z and 0-9 one `_`, leading and trailing `_`
# dropped. ASCII names only.
_scenario_normalize_channel_name() {
    if [[ "$2" == *$'\n'* ]] || LC_ALL=C grep -q '[^ -~]' <<< "$2"; then
        fail "$1: channel name '$2' is not printable ASCII"
    fi
    printf '%s' "$2" | LC_ALL=C tr '[:upper:]' '[:lower:]' \
        | LC_ALL=C sed -E 's/[^a-z0-9]+/_/g; s/^_+//; s/_+$//'
    echo
}

# Deliberate pre-0.12 fleet: the guard and seed_010_row keep old argv/schema.
seed_prepersona_fleet() {
    local config="${1:-}" step spec cid norm cwd out i ids=() insts=() sesss=() cwds=() lines=()
    local -A names=()
    step="seed_prepersona_fleet ${config}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    _scenario_require_010 "${step}"
    (( $# >= 1 )) || fail "${step}: takes <config.json> <channel-id>=<channel-name>..."
    shift
    [[ -f "${config}" ]] || fail "${step}: no file at '${config}'"
    jq -e '.routes | type == "object" and length > 0' "${config}" > /dev/null 2>&1 \
        || fail "${step}: ${config} has no non-empty routes object (not a pre-persona config)"
    for spec in "$@"; do
        [[ "${spec}" == ?*=* ]] || fail "${step}: '${spec}' is not <channel-id>=<channel-name>"
        names["${spec%%=*}"]="${spec#*=}"
    done
    out="$(jq -r '.routes | keys_unsorted[]' "${config}")" || fail "${step}: could not read the routes of ${config}"
    mapfile -t ids <<< "${out}"
    for cid in "${!names[@]}"; do
        jq -e --arg c "${cid}" '.routes | has($c)' "${config}" > /dev/null 2>&1 \
            || fail "${step}: channel ${cid} has a name given but no route in ${config}"
    done
    # Every route is checked and named before the first row is made.
    for cid in "${ids[@]}"; do
        [[ "${cid}" =~ ^[A-Za-z0-9]+$ ]] || fail "${step}: routed channel id '${cid}' is not letters and digits"
        [[ -n "${names[${cid}]+set}" ]] \
            || fail "${step}: no Slack channel name given for routed channel ${cid} (the package reads it from Slack, never from config.json)"
        norm="$(_scenario_normalize_channel_name "${step}" "${names[${cid}]}")" || exit 1
        if [[ -n "${norm}" ]]; then
            insts+=("cscb_${norm}_${cid}")
            sesss+=("slack_bot_${norm}_${cid}")
        else
            insts+=("cscb_${cid}")
            sesss+=("slack_bot_${cid}")
        fi
        cwd="$(jq -r --arg c "${cid}" '.routes[$c].cwd // empty' "${config}")" \
            || fail "${step}: could not read routes[${cid}].cwd"
        # shellcheck disable=SC2088 # a literal ~ in config.json, expanded here
        if [[ "${cwd}" == "~" ]]; then
            cwd="${HOME}"
        elif [[ "${cwd}" == "~/"* ]]; then
            cwd="${HOME}${cwd:1}"
        fi
        [[ "${cwd}" == /* ]] || fail "${step}: routes[${cid}].cwd '${cwd}' is not absolute after ~ expansion"
        cwd="$(realpath -m -s -- "${cwd}")" || fail "${step}: could not normalize ${cwd}"
        [[ -d "${cwd}" ]] || fail "${step}: routes[${cid}].cwd ${cwd} is not a directory"
        cwds+=("${cwd}")
    done
    for i in "${!ids[@]}"; do
        seed_010_row "${insts[i]}" "${sesss[i]}" "${cwds[i]}" service=cscb "channel=${ids[i]}" > /dev/null
        lines+=("${ids[i]} ${insts[i]} ${sesss[i]} ${SEEDED_SESSION_ID} ${SEEDED_PANE_ID}")
    done
    printf '%s\n' "${lines[@]}"
}

# ---------------------------------------------------------------------------
# Reading the shim logs against the CSCB process record (fmk mode)
# ---------------------------------------------------------------------------

# _scenario_to_us <time>: set _SCENARIO_US to <time> (seconds with exactly six
# decimals) in whole microseconds; false for any other text.
_scenario_to_us() {
    [[ "$1" =~ ^([0-9]+)\.([0-9]{6})$ ]] || return 1
    _SCENARIO_US=$(( 10#${BASH_REMATCH[1]} * 1000000 + 10#${BASH_REMATCH[2]} ))
}

# _scenario_record_load <record>: load <record> into _SR_ROLE, _SR_FROM and
# _SR_UNTIL (microseconds; _SR_UNTIL empty while the process runs), one
# element per `proc` entry, and _SR_BY_PID (PID -> its entries' indices).
# An entry's window runs from its `from` time to the earliest `gone` time of
# the same PID and start time.
_scenario_record_load() {
    local file="$1" lines=() line kind a b c d words key i=0
    local -A gone=()
    _SR_ROLE=()
    _SR_FROM=()
    _SR_UNTIL=()
    _SR_ARGV=()
    _SR_START=()
    declare -gA _SR_BY_PID=()
    [[ -f "${file}" ]] || return 0
    mapfile -t lines < "${file}"
    for line in ${lines[@]+"${lines[@]}"}; do
        IFS=$'\t' read -r kind a b c _ <<< "${line}"
        [[ "${kind}" == gone ]] && _scenario_to_us "${c}" || continue
        key="${a}:${b}"
        if [[ -z "${gone[${key}]:-}" ]] || (( _SCENARIO_US < gone[${key}] )); then
            gone["${key}"]="${_SCENARIO_US}"
        fi
    done
    for line in ${lines[@]+"${lines[@]}"}; do
        IFS=$'\t' read -r kind a b c d words <<< "${line}"
        [[ "${kind}" == proc && "${b}" =~ ^[0-9]+$ ]] && _scenario_to_us "${d}" || continue
        _SR_ROLE[i]="${a}"
        _SR_FROM[i]="${_SCENARIO_US}"
        _SR_UNTIL[i]="${gone[${b}:${c}]:-}"
        _SR_ARGV[i]="${words}"
        _SR_START[i]="${c}"
        _SR_BY_PID["${b}"]+=" ${i}"
        i=$(( i + 1 ))
    done
}

# _scenario_role_at <pid> <us>: set _SCENARIO_ROLE to the role of the
# recorded CSCB process that held <pid> at <us> (`server` first); false, and
# empty, when none did. A PID matches only inside its entry's window, so a
# later process given the same PID never matches.
_scenario_role_at() {
    local pid="$1" us="$2" i
    _SCENARIO_ROLE=""
    for i in ${_SR_BY_PID[${pid}]:-}; do
        (( us >= _SR_FROM[i] )) || continue
        [[ -z "${_SR_UNTIL[i]}" ]] || (( us <= _SR_UNTIL[i] )) || continue
        _SCENARIO_ROLE="${_SR_ROLE[i]}"
        [[ "${_SCENARIO_ROLE}" == server ]] && return 0
    done
    [[ -n "${_SCENARIO_ROLE}" ]]
}

# _scenario_split_line <line>: split a shim log line into _L_KIND, _L_US
# (its time in microseconds), _L_PID, _L_PPID, _L_PARENT and _L_RAW_WORDS
# (the quoted fields); false unless it has the format's six fields with a
# time, PID and PPID of the format's shape.
_scenario_split_line() {
    local rest="$1" f=()
    while [[ "${rest}" == *$'\t'* ]]; do
        f+=("${rest%%$'\t'*}")
        rest="${rest#*$'\t'}"
    done
    f+=("${rest}")
    (( ${#f[@]} == 6 )) || return 1
    [[ "${f[2]}" =~ ^[0-9]+$ && "${f[3]}" =~ ^[0-9]+$ ]] || return 1
    _scenario_to_us "${f[1]}" || return 1
    _L_KIND="${f[0]}"
    _L_US="${_SCENARIO_US}"
    _L_PID="${f[2]}"
    _L_PPID="${f[3]}"
    _L_PARENT="${f[4]}"
    _L_RAW_WORDS="${f[5]}"
}

# _scenario_eval_words <array-name> <field>: set the array to the words a
# quoted field gives back, as the shims' headers say (`eval`); false, the
# array empty, when the field does not parse. The field is parsed first in a
# subshell of its own: a parse error in `eval` ends the subshell it runs in,
# so in the caller's own subshell (a command substitution, or the trap's
# re-check) it would end that one with no FAIL line.
_scenario_eval_words() {
    local -n _scenario_eval_words_out="$1"
    _scenario_eval_words_out=()
    ( eval "_scenario_eval_words_probe=($2)" ) > /dev/null 2>&1 || return 1
    eval "_scenario_eval_words_out=($2)" 2> /dev/null
}

# Decode _L_RAW_WORDS into _L_WORDS; false when the field does not decode.
_scenario_decode_words() {
    _scenario_eval_words _L_WORDS "${_L_RAW_WORDS}"
}

# Set _L_VERB and _L_ARGS from _L_WORDS: agent-director's global flags
# (--store-path, --home, --tmux-command, each `--flag value` or
# `--flag=value`, which agent-director takes from anywhere in its argv) are
# dropped; the first word left is the verb, the rest its arguments.
_scenario_ad_verb() {
    local w skip=0 rest=()
    for w in ${_L_WORDS[@]+"${_L_WORDS[@]}"}; do
        if (( skip )); then
            skip=0
            continue
        fi
        case "${w}" in
            --store-path | --home | --tmux-command) skip=1; continue ;;
            --store-path=* | --home=* | --tmux-command=*) continue ;;
        esac
        rest+=("${w}")
    done
    _L_VERB="${rest[0]:-}"
    _L_ARGS=("${rest[@]:1}")
}

# A scenario with an exit-time leak scanner can retain raw shim diagnostics
# in SCENARIO_SHIM_DIAGNOSTICS until that scanner permits their release.
_scenario_shim_diagnostic() {
    if [[ -n "${SCENARIO_SHIM_DIAGNOSTICS:-}" ]]; then
        printf '%s\n' "$1" >> "${SCENARIO_SHIM_DIAGNOSTICS}"
    else
        printf '%s\n' "$1" >&2
    fi
}

# _scenario_complete_log <log>: print complete lines from one read of <log>.
_scenario_complete_log() {
    local line
    while IFS= read -r line; do
        printf '%s\n' "${line}"
    done < "$1"
}

# _scenario_read_log <step> <log> <array-name>: read <log>'s lines into the
# array (none when the log is missing), ignoring an unterminated last line
# still being written; fail, naming <step> and the line, on malformed lines.
_scenario_read_log() {
    local step="$1" log="$2" i last
    local -n _scenario_read_log_lines="$3"
    _scenario_read_log_lines=()
    [[ -f "${log}" ]] || return 0
    mapfile _scenario_read_log_lines < "${log}"
    if (( ${#_scenario_read_log_lines[@]} )); then
        last=$(( ${#_scenario_read_log_lines[@]} - 1 ))
        [[ "${_scenario_read_log_lines[last]}" == *$'\n' ]] || unset '_scenario_read_log_lines[last]'
    fi
    for i in "${!_scenario_read_log_lines[@]}"; do
        _scenario_read_log_lines[i]="${_scenario_read_log_lines[i]%$'\n'}"
        if ! _scenario_split_line "${_scenario_read_log_lines[i]}" \
            || { [[ "${_L_KIND}" == call ]] && ! _scenario_decode_words; }; then
            _scenario_shim_diagnostic "  | ${log##*/}:$(( i + 1 )): ${_scenario_read_log_lines[i]}"
            fail "${step}: ${log} line $(( i + 1 )) is not in the shims' line format"
        fi
    done
}

# _scenario_query_prep <step>: refuse outside fmk mode; on the scenario's own
# record, note new bot servers and close ended entries first; then load the
# record in SCENARIO_CSCB_RECORD.
_scenario_query_prep() {
    [[ "${SCENARIO_FMK}" == 1 ]] || fail "$1: the shim logs and the CSCB process record are for fmk scripts only"
    if [[ "${SCENARIO_CSCB_RECORD}" == "${_SCENARIO_REAL_CSCB_RECORD}" ]]; then
        _scenario_cscb_after || fail "$1: could not update the CSCB process record"
    fi
    _scenario_record_load "${SCENARIO_CSCB_RECORD}"
}

# _scenario_offending <step> <log> <what> <line-number>...: print each
# offending line of <log>, indented, then fail naming <step>, how many and
# their line numbers.
_scenario_offending() {
    local step="$1" log="$2" what="$3" nr list=""
    shift 3
    for nr in "$@"; do
        _scenario_shim_diagnostic "  | ${log##*/}:${nr}: $(sed -n "${nr}p" "${log}")"
        list+="${list:+, }${nr}"
    done
    fail "${step}: $# ${log##*/} line(s) ${what} (line ${list})"
}

# Mark <name> as a closing assertion that passed, when it ran in the
# script's own shell over the scenario's own logs and record.
_scenario_closing_ran() {
    [[ "${BASHPID}" == "$$" ]] || return 0
    [[ "${SCENARIO_TMUX_SHIM_LOG}" == "${_SCENARIO_REAL_TMUX_SHIM_LOG}" \
        && "${SCENARIO_AD_SHIM_LOG}" == "${_SCENARIO_REAL_AD_SHIM_LOG}" \
        && "${SCENARIO_CSCB_RECORD}" == "${_SCENARIO_REAL_CSCB_RECORD}" ]] || return 0
    _scenario_add _SCENARIO_CLOSED "$1"
}

_scenario_closing_passed() {
    local name
    for name in ${_SCENARIO_CLOSED[@]+"${_SCENARIO_CLOSED[@]}"}; do
        [[ "${name}" == "$1" ]] && return 0
    done
    return 1
}

# D1's safety evidence comes from the actual harness -> agent-director ->
# tmux chain. Empty logs, direct harness tmux and destructive global calls
# cannot satisfy this check. The EXIT trap rechecks the original files.
assert_codex_d1_safety() {
    local step=assert_codex_d1_safety ad_lines=() tmux_lines=() parent=() i entry matched spawn=0 send=0 tmux=0
    local -A harness_calls=()
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_query_prep "${step}"
    (( _SCENARIO_START_COUNT == 0 )) && [[ ! -s "${SCENARIO_CSCB_RECORD}" ]] \
        || fail "${step}: D1 must not start a CSCB server"
    _scenario_read_log "${step}" "${SCENARIO_AD_SHIM_LOG}" ad_lines
    _scenario_read_log "${step}" "${SCENARIO_TMUX_SHIM_LOG}" tmux_lines
    for i in "${!ad_lines[@]}"; do
        _scenario_split_line "${ad_lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_decode_words
        _scenario_ad_verb
        if [[ "${_L_VERB}" == delete ]] || _scenario_finished_kill_words; then
            fail "${step}: destructive global agent-director call"
        fi
        _scenario_eval_words parent "${_L_PARENT}" || fail "${step}: unreadable parent"
        [[ "${parent[0]##*/}" == bun && "${parent[1]:-}" == */real-agent/codex-delivery.ts ]] || continue
        harness_calls["${_L_PID}"]+=" ${_L_US}"
        [[ "${_L_VERB}" != spawn ]] || spawn=1
        [[ "${_L_VERB}" != send-keys ]] || send=1
    done
    for i in "${!tmux_lines[@]}"; do
        _scenario_split_line "${tmux_lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_eval_words parent "${_L_PARENT}" || fail "${step}: unreadable tmux parent"
        [[ "${parent[0]##*/}" == agent-director || "${parent[0]##*/}" == agent-director.real ]] \
            || fail "${step}: tmux call outside agent-director"
        matched=0
        for entry in ${harness_calls[${_L_PPID}]:-}; do
            (( entry > _L_US )) || matched=1
        done
        (( matched )) || fail "${step}: tmux call has no preceding harness agent-director call"
        tmux=1
    done
    (( spawn && send && tmux )) || fail "${step}: missing harness spawn, send-keys or agent-director tmux positive control"
    _scenario_closing_ran "${step}"
}

assert_no_server_tmux() {
    local step=assert_no_server_tmux ad_lines=() tmux_lines=() bad=() i j best entry control=0 parent=()
    # Each agent-director call line by its PID: "<us>:<1 when a CSCB process ran it, else 0>".
    local -A ad_calls=()
    _scenario_query_prep "${step}"
    _scenario_read_log "${step}" "${SCENARIO_AD_SHIM_LOG}" ad_lines
    _scenario_read_log "${step}" "${SCENARIO_TMUX_SHIM_LOG}" tmux_lines
    for i in "${!ad_lines[@]}"; do
        _scenario_split_line "${ad_lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        if _scenario_role_at "${_L_PPID}" "${_L_US}"; then
            ad_calls["${_L_PID}"]+=" ${_L_US}:1"
        else
            ad_calls["${_L_PID}"]+=" ${_L_US}:0"
        fi
    done
    for i in "${!tmux_lines[@]}"; do
        _scenario_split_line "${tmux_lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        if _scenario_role_at "${_L_PPID}" "${_L_US}" && [[ "${_SCENARIO_ROLE}" == server ]]; then
            bad+=("$(( i + 1 ))")
            continue
        fi
        (( control )) && continue
        # The positive control: the parent is the agent-director process of
        # the latest call line with its PID at or before this line, that call
        # was a CSCB process's, and the parent's argv[0] is agent-director.
        best=""
        for entry in ${ad_calls[${_L_PPID}]:-}; do
            (( ${entry%:*} <= _L_US )) || continue
            if [[ -z "${best}" ]] || (( ${entry%:*} >= ${best%:*} )); then
                best="${entry}"
            fi
        done
        [[ "${best}" == *:1 && "${_L_PARENT}" != '?' ]] || continue
        _scenario_eval_words parent "${_L_PARENT}" || continue
        j="${parent[0]:-}"
        if [[ "${j##*/}" == agent-director || "${j##*/}" == agent-director.real ]]; then
            control=1
        fi
    done
    (( ${#bad[@]} == 0 )) \
        || _scenario_offending "${step}" "${SCENARIO_TMUX_SHIM_LOG}" "have a bot server the scenario started as their parent" "${bad[@]}"
    (( control )) \
        || fail "${step}: positive control: no line of ${SCENARIO_TMUX_SHIM_LOG} (${#tmux_lines[@]} line(s)) has as its parent an agent-director process that a CSCB process ran, so the tmux shim's log shows no tmux call agent-director made for CSCB"
    _scenario_closing_ran "${step}"
}

assert_no_cscb_include_finished() {
    local step=assert_no_cscb_include_finished lines=() bad=() i control=0
    _scenario_query_prep "${step}"
    _scenario_read_log "${step}" "${SCENARIO_AD_SHIM_LOG}" lines
    for i in "${!lines[@]}"; do
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        if [[ ( "${TEST_NAME:-}" == test-43-fmk-displayed-legacy || "${TEST_NAME:-}" == test-107-fmk-real-legacy-input ) && "${_SCENARIO_INCLUDE_FINISHED_CONTROL:-server}" == legacy-teardown ]]; then
            if _scenario_legacy_stop_parent "${_L_PPID}" "${_L_US}"; then control=1; fi
        elif _scenario_role_at "${_L_PPID}" "${_L_US}" && [[ "${_SCENARIO_ROLE}" == server ]]; then
            control=1
        fi
        _scenario_decode_words
        _scenario_finished_kill_words || continue
        # The scenario's own shell, or a subshell of it (a command
        # substitution or a pipeline element included): a parent with the
        # script's own command line that no CSCB process held.
        if [[ "${_L_PARENT}" == "${SCENARIO_SHELL_CMDLINE}" ]] \
            && ! _scenario_role_at "${_L_PPID}" "${_L_US}"; then
            continue
        fi
        bad+=("$(( i + 1 ))")
    done
    (( ${#bad[@]} == 0 )) \
        || _scenario_offending "${step}" "${SCENARIO_AD_SHIM_LOG}" "run a finished-row kill (kill-finished, or kill with --include-finished) from a parent other than the scenario's own shell or a subshell of it" "${bad[@]}"
    if (( ! control )); then
        if [[ ( "${TEST_NAME:-}" == test-43-fmk-displayed-legacy || "${TEST_NAME:-}" == test-107-fmk-real-legacy-input ) && "${_SCENARIO_INCLUDE_FINISHED_CONTROL:-server}" == legacy-teardown ]]; then
            fail "${step}: positive control: no invocation in ${SCENARIO_AD_SHIM_LOG} has the recorded CSCB stop --stop-bots process as its parent"
        fi
        fail "${step}: positive control: no invocation in ${SCENARIO_AD_SHIM_LOG} (${#lines[@]} line(s)) has a bot server the scenario started as its parent (its version probe), so the shim's log shows no call CSCB made"
    fi
    _scenario_closing_ran "${step}"
}

# Tests 43 and 107 have no serving startup. Their control is an actual shim call
# from the exact stop --stop-bots invocation recorded by cscb_run.
_scenario_legacy_stop_parent() {
    local pid="$1" us="$2" i argv=()
    for i in ${_SR_BY_PID[${pid}]:-}; do
        [[ "${_SR_ROLE[i]}" == run ]] || continue
        (( us >= _SR_FROM[i] )) || continue
        [[ -z "${_SR_UNTIL[i]}" ]] || (( us <= _SR_UNTIL[i] )) || continue
        _scenario_eval_words argv "${_SR_ARGV[i]}" || continue
        if (( ${#argv[@]} == 3 )) && [[ "${argv[0]}" == "${SCENARIO_CLI}" && "${argv[1]}" == stop && "${argv[2]}" == --stop-bots ]]; then
            return 0
        fi
    done
    return 1
}

assert_legacy_teardown_no_finished() {
    [[ "${TEST_NAME}" == test-43-fmk-displayed-legacy || "${TEST_NAME}" == test-107-fmk-real-legacy-input ]] || fail 'legacy teardown control is only for test-43 and test-107'
    local _SCENARIO_INCLUDE_FINISHED_CONTROL=legacy-teardown
    assert_no_cscb_include_finished
    _scenario_closing_ran assert_legacy_teardown_no_finished
}

assert_no_cscb_delete() {
    local step=assert_no_cscb_delete lines=() bad=() i
    _scenario_query_prep "${step}"
    _scenario_read_log "${step}" "${SCENARIO_AD_SHIM_LOG}" lines
    for i in "${!lines[@]}"; do
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_decode_words
        _scenario_ad_verb
        [[ "${_L_VERB}" == delete ]] || continue
        # Only the scenario's own shell, or a subshell of it, may delete: a
        # parent with the script's own command line that no CSCB process
        # held. Any other parent fails, a CSCB process the record does not
        # hold (a server refused before it wrote server.pid) included.
        if [[ "${_L_PARENT}" == "${SCENARIO_SHELL_CMDLINE}" ]] \
            && ! _scenario_role_at "${_L_PPID}" "${_L_US}"; then
            continue
        fi
        bad+=("$(( i + 1 ))")
    done
    (( ${#bad[@]} == 0 )) \
        || _scenario_offending "${step}" "${SCENARIO_AD_SHIM_LOG}" "run delete from a parent other than the scenario's own shell or a subshell of it" "${bad[@]}"
    _scenario_closing_ran "${step}"
}

# _scenario_cscb_ad_scan <step> <print|count> <verb> [<fragment>...]: over the
# agent-director shim's `call` lines whose parent is a CSCB process, the ones
# whose verb is <verb> (any verb when empty) and whose arguments, joined by
# single spaces, hold every fragment in order: print them, or how many.
_scenario_cscb_ad_scan() {
    local step="$1" mode="$2" verb="$3" lines=() i n=0 rest frag ok
    shift 3
    _scenario_query_prep "${step}"
    _scenario_read_log "${step}" "${SCENARIO_AD_SHIM_LOG}" lines
    for i in "${!lines[@]}"; do
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_role_at "${_L_PPID}" "${_L_US}" || continue
        _scenario_decode_words
        _scenario_ad_verb
        [[ -z "${verb}" || "${_L_VERB}" == "${verb}" ]] || continue
        printf -v rest '%s ' ${_L_ARGS[@]+"${_L_ARGS[@]}"}
        rest="${rest% }"
        ok=1
        for frag in "$@"; do
            if [[ "${rest}" != *"${frag}"* ]]; then
                ok=0
                break
            fi
            rest="${rest#*"${frag}"}"
        done
        (( ok )) || continue
        n=$(( n + 1 ))
        if [[ "${mode}" == print ]]; then
            printf '%s\n' "${lines[i]}"
        fi
    done
    if [[ "${mode}" == count ]]; then
        echo "${n}"
    fi
}

shim_verb_lines() {
    local lines=() i
    _scenario_query_prep shim_verb_lines
    _scenario_read_log shim_verb_lines "${SCENARIO_AD_SHIM_LOG}" lines
    for i in "${!lines[@]}"; do
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_decode_words
        _scenario_ad_verb
        if [[ "${_L_VERB}" == "$1" ]]; then
            printf '%s\n' "${lines[i]}"
        fi
    done
    return 0
}

cscb_ad_calls() {
    _scenario_cscb_ad_scan "cscb_ad_calls" print "${1-}" "${@:2}"
}

cscb_ad_count() {
    _scenario_cscb_ad_scan "cscb_ad_count" count "${1-}" "${@:2}"
}

# True when `cscb_ad_count <verb> [<fragment>...]` is above <count>.
_scenario_cscb_ad_above() {
    local count="$1" n
    shift
    n="$(cscb_ad_count "$@")" || return 1
    (( n > count ))
}

wait_for_cscb_ad_call() {
    local before="${1:-}" timeout_s="${2:-}" step="${3:-}" n
    (( $# >= 4 )) || fail "wait_for_cscb_ad_call: takes <count-before> <timeout-s> <step> <verb> [<fragment>...]"
    shift 3
    [[ "${before}" =~ ^[0-9]+$ ]] || fail "${step}: count '${before}' is not a whole number"
    _scenario_check_timeout "${timeout_s}" "${step}"
    if ! _scenario_poll_until "${timeout_s}" _scenario_cscb_ad_above "${before}" "$@"; then
        n="$(cscb_ad_count "$@")" || exit 1
        fail "${step} (not within ${timeout_s}s; CSCB's calls matching '$*' stayed at ${n}, not above ${before})"
    fi
    cscb_ad_calls "$@" | sed -n "$(( before + 1 ))p"
}

# ---------------------------------------------------------------------------
# Scenario 10's harness additions (fmk mode; each a harness addition)
# ---------------------------------------------------------------------------

# _scenario_printed <step> <entry> [<arg>...]: print fixtures/fmk-texts.ts's
# value for <entry>; fail when the printer fails.
_scenario_printed() {
    local step="$1" entry="$2" out
    shift 2
    out="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" "${entry}" "$@")" \
        || fail "${step}: fmk-texts could not print ${entry}"
    printf '%s\n' "${out}"
}

start_second_tmux_server() {
    local name="${1:-${SCENARIO_TAG}_second}" step="start_second_tmux_server" dir sock out pid sid got
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    _scenario_check_session_name "${step}" "${name}"
    [[ -z "${SECOND_TMUX_SOCKET:-}" ]] \
        || fail "${step}: a second tmux server was already started (${SECOND_TMUX_SOCKET})"
    dir="${SCENARIO_ROOT}/tmux-second/tmux-$(id -u)"
    sock="${dir}/default"
    [[ "${sock}" != "${TMUX_TMPDIR}"/* ]] || fail "${step}: refused: ${sock} is under the scenario's own TMUX_TMPDIR"
    mkdir -p -- "${dir}" || fail "${step}: could not create ${dir}"
    chmod 00700 "${SCENARIO_ROOT}/tmux-second" "${dir}" || fail "${step}: could not set the modes of ${dir}"
    [[ ! -e "${sock}" ]] || fail "${step}: ${sock} already exists"
    out="$("${SCENARIO_REAL_TMUX}" -S "${sock}" new-session -d -P -F '#{pid} #{session_id}' -s "${name}" 2> "${SCENARIO_ROOT}/harness-tmux.err")" \
        || fail "${step}: tmux new-session on ${sock} failed: $(_scenario_tmux_err)"
    read -r pid sid <<< "${out}"
    [[ "${pid}" =~ ^[0-9]+$ && "${sid}" =~ ^\$[0-9]+$ ]] \
        || fail "${step}: tmux new-session printed '${out}', not a server pid and a session id"
    got="$("${SCENARIO_REAL_TMUX}" -S "${sock}" list-sessions -F '#{pid}' 2> "${SCENARIO_ROOT}/harness-tmux.err")" \
        || fail "${step}: ${sock} does not answer: $(_scenario_tmux_err)"
    [[ "${got%%$'\n'*}" == "${pid}" && -S "${sock}" ]] \
        || fail "${step}: ${sock} answers with server pid '${got%%$'\n'*}', not the new server's ${pid}"
    pid_alive "${pid}" || fail "${step}: the new tmux server ${pid} is not running"
    SECOND_TMUX_SOCKET="${sock}"
    SECOND_TMUX="${sock},${pid},${sid#\$}"
    printf '%s\n' "${SECOND_TMUX}"
}


# _scenario_ad_window <step> <from-mark> <to-mark|->: copy the shim log's
# lines after <from-mark> up to <to-mark> to a new file under SCENARIO_ROOT
# and print its path.
_scenario_ad_window() {
    local step="$1" from="$2" to="$3" file
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ "${from}" =~ ^[0-9]+$ ]] || fail "${step}: mark '${from}' is not a line count"
    if [[ "${to}" == - ]]; then
        to="$(ad_shim_mark)"
    fi
    [[ "${to}" =~ ^[0-9]+$ ]] || fail "${step}: mark '${to}' is not a line count"
    mkdir -p -- "${SCENARIO_ROOT}/ad-windows" || fail "${step}: could not create ${SCENARIO_ROOT}/ad-windows"
    file="$(mktemp "${SCENARIO_ROOT}/ad-windows/window.XXXXXX")" || fail "${step}: could not create a window file"
    if (( to > from )); then
        sed -n "$(( from + 1 )),${to}p" "${SCENARIO_AD_SHIM_LOG}" > "${file}" \
            || fail "${step}: could not copy lines $(( from + 1 )) to ${to} of ${SCENARIO_AD_SHIM_LOG}"
    fi
    printf '%s\n' "${file}"
}

cscb_ad_calls_between() {
    local file
    file="$(_scenario_ad_window "cscb_ad_calls_between" "${1-}" "${2-}")" || exit 1
    ( SCENARIO_AD_SHIM_LOG="${file}"; cscb_ad_calls "${3-}" "${@:4}" )
}

cscb_ad_count_between() {
    local file
    file="$(_scenario_ad_window "cscb_ad_count_between" "${1-}" "${2-}")" || exit 1
    ( SCENARIO_AD_SHIM_LOG="${file}"; cscb_ad_count "${3-}" "${@:4}" )
}

# _scenario_slack_record <step> <record>: fail unless <record> is a file under
# SCENARIO_ROOT.
_scenario_slack_record() {
    require_ci_image "$1"
    [[ -n "$2" && "$2" == "${SCENARIO_ROOT}"/* && -f "$2" ]] \
        || fail "$1: '$2' is not a Slack stub record under SCENARIO_ROOT"
}

slack_record_mark() {
    local record="${1:-}" out
    _scenario_slack_record "slack_record_mark" "${record}"
    out="$(jq -s 'map(.seq // 0) | max // 0' "${record}")" \
        || fail "slack_record_mark: jq could not read ${record}"
    printf '%s\n' "${out}"
}

slack_label_posts() {
    local record="${1:-}" label="${2:-}" after="${3:-0}" step="slack_label_posts ${2:-}"
    _scenario_slack_record "${step}" "${record}"
    [[ -n "${label}" ]] || fail "${step}: no label given"
    [[ "${after}" =~ ^[0-9]+$ ]] || fail "${step}: '${after}' is not a seq"
    jq -c --arg l "${label}" --argjson a "${after}" \
        'select(.event == "api" and .method == "chat.postMessage" and .label == $l and (.seq // 0) > $a) | .text' \
        "${record}" || fail "${step}: jq could not read ${record}"
}

# ---------------------------------------------------------------------------
# Scenario 26's harness additions (fmk mode; each a harness addition)
# ---------------------------------------------------------------------------

# The tmux options agent-director labels a session (@ad_owner) and its worker
# pane (@ad_pane) with: the names `_scenario_set_labels` sets. Read by the
# scenario scripts.
# shellcheck disable=SC2034
SCENARIO_AD_OWNER_OPTION='@ad_owner'
# shellcheck disable=SC2034
SCENARIO_AD_PANE_OPTION='@ad_pane'

# _scenario_panes_of <step> <tmux-arg>...: print `<session id> <pane id>
# <pane pid>` for every pane of the server the tmux arguments reach, sorted;
# fail when it does not answer.
_scenario_panes_of() {
    local step="$1" out
    shift
    out="$("${SCENARIO_REAL_TMUX}" "$@" list-panes -a -F '#{session_id} #{pane_id} #{pane_pid}' 2> "${SCENARIO_ROOT}/harness-tmux.err")" \
        || fail "${step}: tmux $* list-panes failed: $(_scenario_tmux_err)"
    sort <<< "${out}"
}

restore_tmux_socket() {
    local moved="${1:-}" step sock out line old_pid path new_pid before after pane_pid
    step="restore_tmux_socket ${moved}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    [[ "${moved}" =~ ^(.+)\.rebound-[0-9]+$ ]] \
        || fail "${step}: '${moved}' is not a socket rebind_tmux_socket moved (<socket>.rebound-<n>)"
    sock="${BASH_REMATCH[1]}"
    [[ "${moved}" == "${SCENARIO_ROOT}/tmux/"* && "${moved}" != */../* && -S "${moved}" ]] \
        || fail "${step}: refused: '${moved}' is not a socket under ${SCENARIO_ROOT}/tmux"
    # The recorded server, on the moved socket.
    out="$("${SCENARIO_REAL_TMUX}" -S "${moved}" list-sessions -F '#{pid} #{socket_path}' 2> "${SCENARIO_ROOT}/harness-tmux.err")" \
        || fail "${step}: no tmux server answers on ${moved}: $(_scenario_tmux_err)"
    line="${out%%$'\n'*}"
    old_pid="${line%% *}"
    path="${line#* }"
    [[ "${old_pid}" =~ ^[0-9]+$ ]] || fail "${step}: tmux gave server pid '${old_pid}' on ${moved}"
    [[ "${path}" == "${sock}" ]] || fail "${step}: the server on ${moved} has socket path '${path}', not ${sock}"
    before="$(_scenario_panes_of "${step}" -S "${moved}")" || exit 1
    # The other server, at the socket path, named with -S like every call
    # here, so the one ended is the server at <socket> and never the recorded
    # one (on <moved-socket>).
    out="$(_scenario_tmux -S "${sock}" list-sessions -F '#{pid}')" \
        || fail "${step}: no tmux server answers at ${sock}: $(_scenario_tmux_err)"
    new_pid="${out%%$'\n'*}"
    [[ "${new_pid}" =~ ^[0-9]+$ && "${new_pid}" != "${old_pid}" ]] \
        || fail "${step}: ${sock} answers with server pid '${new_pid}', not another server than the recorded ${old_pid}"
    _scenario_tmux -S "${sock}" kill-server || fail "${step}: tmux kill-server at ${sock} failed: $(_scenario_tmux_err)"
    _scenario_poll_until "${SCENARIO_TMUX_STOP_S}" _scenario_pid_gone "${new_pid}" \
        || fail "${step}: the other tmux server ${new_pid} still runs ${SCENARIO_TMUX_STOP_S} s after kill-server"
    pid_alive "${old_pid}" || fail "${step}: the recorded tmux server ${old_pid} is gone"
    mv -f -- "${moved}" "${sock}" || fail "${step}: could not move ${moved} back to ${sock}"
    out="$(_scenario_tmux -S "${sock}" list-sessions -F '#{pid}')" \
        || fail "${step}: no tmux server answers at ${sock} after the move: $(_scenario_tmux_err)"
    [[ "${out%%$'\n'*}" == "${old_pid}" ]] \
        || fail "${step}: ${sock} answers with server pid '${out%%$'\n'*}', not the recorded server's ${old_pid}"
    after="$(_scenario_panes_of "${step}" -S "${sock}")" || exit 1
    [[ "${after}" == "${before}" ]] \
        || fail "${step}: the recorded server's sessions and panes changed: '${before//$'\n'/; }' -> '${after//$'\n'/; }'"
    while read -r _ _ pane_pid; do
        [[ -z "${pane_pid}" ]] || pid_alive "${pane_pid}" \
            || fail "${step}: pane process ${pane_pid} of the recorded server no longer runs"
    done <<< "${after}"
    REBOUND_SOCKET=""
    printf '%s\n' "${old_pid}"
}

# _scenario_cscb_tmux_scan <step> <print|count> [<fragment>...]: over the
# tmux shim's `call` lines whose parent is a CSCB process, the ones whose
# words, joined by single spaces, hold every fragment in order: print them,
# or how many.
_scenario_cscb_tmux_scan() {
    local step="$1" mode="$2" lines=() i n=0 rest frag ok
    shift 2
    _scenario_query_prep "${step}"
    _scenario_read_log "${step}" "${SCENARIO_TMUX_SHIM_LOG}" lines
    for i in "${!lines[@]}"; do
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_role_at "${_L_PPID}" "${_L_US}" || continue
        _scenario_decode_words
        printf -v rest '%s ' ${_L_WORDS[@]+"${_L_WORDS[@]}"}
        rest="${rest% }"
        ok=1
        for frag in "$@"; do
            if [[ "${rest}" != *"${frag}"* ]]; then
                ok=0
                break
            fi
            rest="${rest#*"${frag}"}"
        done
        (( ok )) || continue
        n=$(( n + 1 ))
        if [[ "${mode}" == print ]]; then
            printf '%s\n' "${lines[i]}"
        fi
    done
    if [[ "${mode}" == count ]]; then
        echo "${n}"
    fi
}

cscb_tmux_calls() {
    _scenario_cscb_tmux_scan "cscb_tmux_calls" print "$@"
}

cscb_tmux_count() {
    _scenario_cscb_tmux_scan "cscb_tmux_count" count "$@"
}

# Bound on a worker's process ending after end_worker_without_session_end's
# SIGKILL, in seconds.
SCENARIO_WORKER_END_S=10

end_worker_without_session_end() {
    local pane="${1:-}" step out pid dead
    step="end_worker_without_session_end ${pane}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    [[ "${pane}" =~ ^%[0-9]+$ ]] || fail "${step}: '${pane}' is not a pane id (%N)"
    out="$(_scenario_tmux display-message -p -t "${pane}" '#{pane_pid} #{pane_dead}')" \
        || fail "${step}: no pane ${pane} on the scenario's tmux server: $(_scenario_tmux_err)"
    read -r pid dead <<< "${out}"
    if [[ ! "${pid}" =~ ^[0-9]+$ || "${dead}" != 0 ]] || ! pid_alive "${pid}"; then
        fail "${step}: pane ${pane} reads pid '${pid}', dead '${dead}': no live process runs in it"
    fi
    # SIGKILL: the process runs none of its own code again, so it fires no
    # hook (the stub fires SessionEnd only on its sentinel) and runs no trap.
    kill -KILL "${pid}" 2> /dev/null || fail "${step}: could not signal pane ${pane}'s process ${pid}"
    _scenario_poll_until "${SCENARIO_WORKER_END_S}" _scenario_pid_gone "${pid}" \
        || fail "${step}: pane ${pane}'s process ${pid} still runs ${SCENARIO_WORKER_END_S} s after SIGKILL"
    printf '%s %s\n' "${pane}" "${pid}"
}

# Bound on a stub's MCP session client ending after end_stub_mcp_session's
# SIGTERM, in seconds.
SCENARIO_MCP_CLIENT_END_S=10

end_stub_mcp_session() {
    local pane="${1:-}" step out stub_pid dead clients=() client
    step="end_stub_mcp_session ${pane}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_tmux_check "${step}"
    [[ "${pane}" =~ ^%[0-9]+$ ]] || fail "${step}: '${pane}' is not a pane id (%N)"
    out="$(_scenario_tmux display-message -p -t "${pane}" '#{pane_pid} #{pane_dead}')" \
        || fail "${step}: no pane ${pane} on the scenario's tmux server: $(_scenario_tmux_err)"
    read -r stub_pid dead <<< "${out}"
    if [[ ! "${stub_pid}" =~ ^[0-9]+$ || "${dead}" != 0 ]] || ! pid_alive "${stub_pid}"; then
        fail "${step}: pane ${pane} reads pid '${stub_pid}', dead '${dead}': no live process runs in it"
    fi
    grep -qzxF -- "${SCENARIO_BIN}/claude" "/proc/${stub_pid}/cmdline" 2> /dev/null \
        || fail "${step}: refused: pane ${pane}'s process ${stub_pid} is not the scenario's stub ${SCENARIO_BIN}/claude"
    # The stub's MCP session client (stub-claude.sh open_mcp_session): a child
    # of the stub, run with bun on the copy beside the stub.
    mapfile -t clients < <(pgrep -P "${stub_pid}" -f -- 'stub-mcp-session\.ts' || true)
    (( ${#clients[@]} == 1 )) \
        || fail "${step}: the stub ${stub_pid} runs ${#clients[@]} MCP session client(s) (${clients[*]-none}), not one"
    client="${clients[0]}"
    grep -qzxF -- "${SCENARIO_BIN}/stub-mcp-session.ts" "/proc/${client}/cmdline" 2> /dev/null \
        || fail "${step}: refused: the stub's child ${client} does not run the scenario's client ${SCENARIO_BIN}/stub-mcp-session.ts"
    pid_alive "${client}" || fail "${step}: the stub's MCP session client ${client} no longer runs"
    kill -TERM "${client}" 2> /dev/null || fail "${step}: could not signal the stub's MCP session client ${client}"
    _scenario_poll_until "${SCENARIO_MCP_CLIENT_END_S}" _scenario_pid_gone "${client}" \
        || fail "${step}: the stub's MCP session client ${client} still runs ${SCENARIO_MCP_CLIENT_END_S} s after SIGTERM"
    pid_alive "${stub_pid}" || fail "${step}: the stub ${stub_pid} no longer runs after its MCP session client ended"
    printf '%s %s %s\n' "${pane}" "${stub_pid}" "${client}"
}

# ---------------------------------------------------------------------------
# Readers for the latch scenarios (fmk mode; harness additions)
# ---------------------------------------------------------------------------

# _scenario_check_mark <step> <what> <value>: fail unless <value> is a mark (a
# whole number) or `-`.
_scenario_check_mark() {
    [[ "$3" == - || "$3" =~ ^[0-9]+$ ]] \
        || fail "$1: ${2} '$3' is not a mark (a whole number from ad_shim_mark or tmux_shim_mark) or -"
}

# _scenario_in_window <position> <from-mark> <to-mark>: true when the line at
# <position> is after <from-mark> and up to <to-mark> (`-`: no bound).
_scenario_in_window() {
    { [[ "$2" == - ]] || (( $1 > $2 )); } && { [[ "$3" == - ]] || (( $1 <= $3 )); }
}

# _scenario_log_mark <step> <log>: print how many lines <log> holds (0 when
# there is no log).
_scenario_log_mark() {
    [[ "${SCENARIO_FMK}" == 1 ]] || fail "$1: the shim logs are for fmk scripts only"
    if [[ ! -f "$2" ]]; then
        echo 0
        return 0
    fi
    wc -l < "$2" | tr -d ' '
}

ad_shim_mark() {
    _scenario_log_mark ad_shim_mark "${SCENARIO_AD_SHIM_LOG}"
}

# Resolve a call to exactly one recorded server lifetime and its state binding.
# Shim-call and process-record times both have us precision; reload ordering
# is established separately by positions in the SAME shim log, never log time.
_scenario_template_life() {
    local parent="$1" us="$2" i kind pid st dir life=''
    _SCENARIO_TEMPLATE_LIFE=''
    _SCENARIO_TEMPLATE_STATE=''
    for i in ${_SR_BY_PID[${parent}]:-}; do
        [[ "${_SR_ROLE[i]}" == server ]] || continue
        (( us >= _SR_FROM[i] )) || continue
        [[ -z "${_SR_UNTIL[i]}" ]] || (( us <= _SR_UNTIL[i] )) || continue
        life="${parent}:${_SR_START[i]}"
        [[ -z "${_SCENARIO_TEMPLATE_LIFE}" || "${_SCENARIO_TEMPLATE_LIFE}" == "${life}" ]] || return 1
        _SCENARIO_TEMPLATE_LIFE="${life}"
    done
    [[ -n "${_SCENARIO_TEMPLATE_LIFE}" ]] || return 1
    while IFS=$'\t' read -r kind pid st dir; do
        [[ "${kind}" == state && "${pid}:${st}" == "${_SCENARIO_TEMPLATE_LIFE}" ]] || continue
        [[ -z "${_SCENARIO_TEMPLATE_STATE}" || "${_SCENARIO_TEMPLATE_STATE}" == "${dir}" ]] || return 1
        _SCENARIO_TEMPLATE_STATE="${dir}"
    done < "${SCENARIO_CSCB_RECORD}"
    [[ -n "${_SCENARIO_TEMPLATE_STATE}" ]]
}

# Confirmation cuts alone join the shim's data-inode lock (the writer uses
# flock -x 9 on its append descriptor). Read through that locked descriptor;
# an incomplete final record can never become part of a later reload window.
_scenario_reload_mark() {
    [[ "${SCENARIO_FMK}" == 1 ]] || return 1
    (
        flock -s 9 || exit 1
        [[ "${SCENARIO_AD_SHIM_LOG}" -ef /dev/fd/9 ]] || exit 1
        python3 -I -c 'import sys
count = 0
last = b""
for block in iter(lambda: sys.stdin.buffer.read(65536), b""):
    count += block.count(b"\n")
    last = block[-1:]
if last and last != b"\n":
    sys.exit(1)
print(count)
' <&9 || exit 1
        [[ "${SCENARIO_AD_SHIM_LOG}" -ef /dev/fd/9 ]] || exit 1
    ) 9< "${SCENARIO_AD_SHIM_LOG}"
}

# Confirm one pending file, retaining passive line-count cuts in the AD shim
# log immediately before rename and after the supplied completion observer.
# The observer is the caller's existing wait, with its existing bound. Require
# one new applied completion in this state and the same live server throughout.
confirm_reload_with_marks() {
    local step="$1" config="$2" pid st life before after applied baseline line
    shift 2
    require_scenario_home confirm_reload_with_marks
    [[ "${config}" == "${SLACK_STATE_DIR}/config.json" && $# -gt 0 ]] || fail "${step}: invalid reload confirmation"
    _scenario_query_prep confirm_reload_with_marks
    pid="$(server_pid)"
    st="$(_scenario_proc_starttime "${pid}")"
    [[ "${pid}" =~ ^[0-9]+$ && "${st}" =~ ^[0-9]+$ ]] || fail "${step}: no live server for reload"
    _scenario_to_us "${EPOCHREALTIME/,/.}" || fail "${step}: invalid observation time"
    _scenario_template_life "${pid}" "${_SCENARIO_US}" || fail "${step}: server has no unique recorded lifetime/state"
    life="${_SCENARIO_TEMPLATE_LIFE}"
    [[ "${life}" == "${pid}:${st}" && "${_SCENARIO_TEMPLATE_STATE}" == "${SLACK_STATE_DIR}" ]] || fail "${step}: reload state/server mismatch"
    applied="$(matcher '[slack] reload-applied:' "\"${SLACK_STATE_DIR}/config.json.last-applied\"")"
    baseline="$(count_log "${applied}")"
    before="$(_scenario_reload_mark)" || fail "${step}: could not take complete locked before-cut"
    mv -- "${config}.pending" "${config}.apply" || fail "${step}: could not confirm the reload"
    "$@" || fail "${step}: reload completion observer failed"
    after="$(_scenario_reload_mark)" || fail "${step}: could not take complete locked after-cut"
    [[ "$(count_log "${applied}")" == "$(( baseline + 1 ))" ]] || fail "${step}: no unique fresh applied completion"
    [[ "$(server_pid)" == "${pid}" && "$(_scenario_proc_starttime "${pid}")" == "${st}" ]] || fail "${step}: server lifetime changed during reload"
    (( after >= before )) || fail "${step}: shim log shrank during reload"
    printf -v line 'reload\t%s\t%s\t%s\t%s\t%s\t%s' "${pid}" "${st}" "${before}" "${after}" "${SLACK_STATE_DIR}" "${SCENARIO_AD_SHIM_LOG}"
    _scenario_record_append "${line}" || fail "${step}: could not record reload marks"
}

# Select exactly one physically enclosing reload window for this lifetime.
# Existing marks are cuts after N complete lines: both calls must be > before
# and <= after. No timestamp, including an overlapping millisecond, substitutes.
_scenario_template_window() {
    local life="$1" state="$2" pos="$3" limit="$4" kind pid st before after dir log n=0 matches=0
    _SCENARIO_TEMPLATE_WINDOW=''
    while IFS=$'\t' read -r kind pid st before after dir log; do
        n=$(( n + 1 ))
        [[ "${kind}" == reload && "${pid}:${st}" == "${life}" ]] || continue
        [[ "${dir}" == "${state}" && "${log}" == "${SCENARIO_AD_SHIM_LOG}" ]] || continue
        [[ "${before}" =~ ^[0-9]+$ && "${after}" =~ ^[0-9]+$ ]] || return 1
        (( after >= before && after <= limit )) || return 1
        _scenario_in_window "${pos}" "${before}" "${after}" || continue
        matches=$(( matches + 1 ))
        _SCENARIO_TEMPLATE_WINDOW="${life}:${n}"
    done < "${SCENARIO_CSCB_RECORD}"
    (( matches == 1 ))
}

# The legacy helper name is retained for its callers. Each server life installs
# busy-send Claude, typed Claude and Codex exactly once, before any apply. A
# version-refused life has version probes alone and installs no templates.
assert_paired_boot_templates() {
    require_scenario_home assert_paired_boot_templates
    _scenario_query_prep assert_paired_boot_templates
    local typed busy codex reply rows pos at parent verb id args ordinal count=0 life state limit i
    local kind pid st before after dir log previous words=() expected=()
    local -A seen=() active=() versions=() states=() last_boot=() last_after=()
    typed="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" AGENT_DELIVERY_TEMPLATE_NAMES typed)"
    busy="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" AGENT_DELIVERY_TEMPLATE_NAMES busy_send)"
    codex="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" AGENT_DELIVERY_TEMPLATE_NAMES codex)"
    reply="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" REPLY_TOOL_ALLOW_RULE)"
    rows="$(_scenario_cscb_ad_rows assert_paired_boot_templates '' '' - -)"
    limit="$(_scenario_reload_mark)" || fail 'Template audit requires a complete locked shim log'
    while IFS=$'\t' read -r pos at parent verb id args; do
        [[ -n "${pos}" ]] || continue
        _scenario_to_us "${at}" || fail 'Template call has invalid time'
        # Other registered CSCB callers (CLI/driver) cannot supply a server boot.
        _scenario_role_at "${parent}" "${_SCENARIO_US}" || fail 'Template audit call has no recorded caller'
        [[ "${_SCENARIO_ROLE}" == server ]] || continue
        _scenario_template_life "${parent}" "${_SCENARIO_US}" || fail 'Template call has no unique server lifetime/state'
        life="${_SCENARIO_TEMPLATE_LIFE}"; state="${_SCENARIO_TEMPLATE_STATE}"
        states[${life}]="${state}"
        if [[ "${verb}" == version ]]; then versions[${life}]=1; continue; fi
        active[${life}]=1
        [[ "${verb}" == make-template ]] || continue
        ordinal=$(( ${seen[${life}]:-0} + 1 ))
        case "${ordinal}" in
            1) expected=(--name "${busy}" --agent claude --relay-mode on --overwrite --delivery busy_send --label service=cscb --allow "${reply}" --deny AskUserQuestion) ;;
            2) expected=(--name "${typed}" --agent claude --relay-mode on --overwrite --delivery typed --label service=cscb --allow "${reply}" --deny AskUserQuestion) ;;
            3) expected=(--name "${codex}" --agent codex --relay-mode on --overwrite --label service=cscb) ;;
            *) fail 'Template call after the three boot installs (apply refresh is forbidden)' ;;
        esac
        _scenario_eval_words words "${args}" || fail 'Template argv cannot be decoded'
        (( ${#words[@]} == ${#expected[@]} )) || fail 'Template argv has missing or extra fields/defaults/arguments'
        for i in "${!expected[@]}"; do
            [[ "${words[i]}" == "${expected[i]}" ]] || fail 'Template argv differs from the exact boot variant'
        done
        seen[${life}]="${ordinal}"; last_boot[${life}]="${pos}"
        count=$(( count + 1 ))
    done <<< "${rows}"
    (( count >= 3 )) || fail 'no three-Template boot positive control'
    for pid in "${!_SR_BY_PID[@]}"; do
      for i in ${_SR_BY_PID[${pid}]}; do
        [[ "${_SR_ROLE[i]}" == server ]] || continue
        life="${pid}:${_SR_START[i]}"
        if [[ -n "${active[${life}]:-}" ]]; then
            [[ "${seen[${life}]:-0}" == 3 ]] || fail 'Template calls omit a server life or boot variant'
        else
            [[ -n "${versions[${life}]:-}" && "${seen[${life}]:-0}" == 0 ]] || fail 'Template-free server has no version-refusal evidence'
        fi
      done
    done
    # Keep the confirmation's locked physical cuts and lifetime/state binding.
    # Since every install is a boot install, all must precede each before-cut.
    while IFS=$'\t' read -r kind pid st before after dir log; do
        [[ "${kind}" == reload ]] || continue
        life="${pid}:${st}"
        [[ "${seen[${life}]:-0}" == 3 && "${states[${life}]:-}" == "${dir}" && "${log}" == "${SCENARIO_AD_SHIM_LOG}" ]] \
            || fail 'Template apply evidence has a foreign lifetime/state/shim binding'
        [[ "${before}" =~ ^[0-9]+$ && "${after}" =~ ^[0-9]+$ ]] || fail 'Template apply evidence has invalid physical cuts'
        previous="${last_after[${life}]:-${last_boot[${life}]}}"
        (( before >= last_boot[${life}] && after >= before && after <= limit && before >= previous )) \
            || fail 'Template apply evidence overlaps, precedes boot or exceeds the complete log'
        last_after[${life}]="${after}"
    done < "${SCENARIO_CSCB_RECORD}"
    echo "recorded: three boot Templates per server life; zero apply refresh (${count} calls, outside delivery windows)"
}

tmux_shim_mark() {
    _scenario_log_mark tmux_shim_mark "${SCENARIO_TMUX_SHIM_LOG}"
}

# Deliberate pre-0.12 log contract: old-client calls retain their old flag.
# Set _L_ID to the value of either id flag in _L_ARGS (`--flag value`
# or `--flag=value`); empty when the call carries none.
_scenario_ad_id() {
    local i
    _L_ID=""
    for (( i = 0; i < ${#_L_ARGS[@]}; i++ )); do
        case "${_L_ARGS[i]}" in
            --instance-id | --claude-instance-id)
                _L_ID="${_L_ARGS[i + 1]:-}"
                return 0
                ;;
            --instance-id=* | --claude-instance-id=*)
                _L_ID="${_L_ARGS[i]#*=}"
                return 0
                ;;
        esac
    done
}

# Print _SCENARIO_US-style microseconds <us> as the logs' time (six decimals).
_scenario_us_text() {
    printf '%d.%06d\n' $(( $1 / 1000000 )) $(( $1 % 1000000 ))
}

# _scenario_cscb_ad_rows <step> <instance-id|*|> <verb> <from-mark> <to-mark>:
# print the rows (see the header) of the agent-director shim's `call` lines
# whose parent is a CSCB process, inside the window, whose instance id is
# <instance-id> (`*`: any call carrying one; empty: any call) and whose verb
# is <verb> (empty: any verb).
_scenario_cscb_ad_rows() {
    local step="$1" id="$2" verb="$3" from="$4" to="$5" lines=() i args
    _scenario_query_prep "${step}"
    _scenario_read_log "${step}" "${SCENARIO_AD_SHIM_LOG}" lines
    for i in "${!lines[@]}"; do
        _scenario_in_window "$(( i + 1 ))" "${from}" "${to}" || continue
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_role_at "${_L_PPID}" "${_L_US}" || continue
        _scenario_decode_words
        _scenario_ad_verb
        [[ -z "${verb}" || "${_L_VERB}" == "${verb}" ]] || continue
        _scenario_ad_id
        case "${id}" in
            "") ;;
            '*') [[ -n "${_L_ID}" ]] || continue ;;
            *) [[ "${_L_ID}" == "${id}" ]] || continue ;;
        esac
        args=""
        if (( ${#_L_ARGS[@]} > 0 )); then
            printf -v args '%q ' "${_L_ARGS[@]}"
            args="${args% }"
        fi
        printf '%s\t%s\t%s\t%s\t%s\t%s' "$(( i + 1 ))" "$(_scenario_us_text "${_L_US}")" "${_L_PPID}" \
            "${_L_VERB}" "${_L_ID:--}" "${args}"
        [[ "${6:-}" != with-pid ]] || printf '\t%s' "${_L_PID}"
        printf '\n'
    done
}

ad_cscb_calls() {
    local id="${1:-}" from="${2:--}" to="${3:--}" pid="${4:-}"
    [[ -z "${pid}" || "${pid}" == with-pid ]] || fail "ad_cscb_calls: unknown projection ${pid}"
    [[ -n "${id}" ]] || fail "ad_cscb_calls: no instance id given (or * for every call carrying one)"
    _scenario_check_mark ad_cscb_calls "<from-mark>" "${from}"
    _scenario_check_mark ad_cscb_calls "<to-mark>" "${to}"
    _scenario_cscb_ad_rows ad_cscb_calls "${id}" "" "${from}" "${to}" "${pid}"
}

# Reject a list that could not have selected this tick's row. Labels come
# from a passive store read, never an active CLI read during attribution.
_scenario_mark_list_selects() {
    local id="$1" prior="$2" i arg value key row=""
    require_ci_image ad_mark_caller
    require_scenario_home ad_mark_caller
    for (( i = 0; i < ${#_L_ARGS[@]}; i++ )); do
        arg="${_L_ARGS[i]}"
        case "${arg}" in
            --state | --label) i=$(( i + 1 )); value="${_L_ARGS[i]:-}" ;;
            --state=* | --label=*) value="${arg#*=}"; arg="${arg%%=*}" ;;
            *) continue ;;
        esac
        if [[ "${arg}" == --state ]]; then
            [[ -n "${prior}" && ",${value}," == *",${prior},"* ]] || return 1
        else
            [[ "${value}" == *=* ]] || return 1
            key="${value%%=*}"
            [[ -n "${row}" ]] || row="$(ad_store_peek "${id}")" || return 1
            jq -e --arg key "${key}" --arg value "${value#*=}" '.labels[$key] == $value' <<< "${row}" > /dev/null || return 1
        fi
    done
}

# The confirmation entry point supplies observation fields through locals;
# the tick entry point retains its source-specific selection and projection.
ad_confirmed_mark_callers() {
    local _scenario_confirmed_row="$1" _scenario_confirmed_prior="$2"
    require_ci_image ad_confirmed_mark_callers
    require_scenario_home ad_confirmed_mark_callers
    ad_mark_caller "" "$3" - "$4"
}

ad_mark_caller() {
    local tick="${1:-}" from="${2:--}" by="${3:--}" step="ad_mark_caller" id source ts prior tick_ms by_us="" lines=() i role
    local found=() other="" offsets=() offset=0 end_lines=() end_line end_text end_us end_key ended
    local LC_ALL=C # byte offsets, including multibyte argv, not character counts
    local -A parents=() call_keys=() end_bounds=() end_seen=()
    local through="${4:--}" row_text
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_check_mark "${step}" "<from-mark>" "${from}"
    _scenario_check_mark "${step}" "<through-mark>" "${through}"
    if [[ "${by}" != - ]]; then
        _scenario_to_us "${by}" || fail "${step}: <by> '${by}' is not a time with six decimals, or -"
        by_us="${_SCENARIO_US}"
    fi
    if [[ -n "${_scenario_confirmed_row:-}" ]]; then
        step=ad_confirmed_mark_callers
        jq -e 'type == "object" and .state == "missing" and
            .confirmations.state.status == "confirmed" and .confirmations.state.reason == null and
            (.confirmations.state.source | type == "string" and length > 0)' \
            <<< "${_scenario_confirmed_row}" > /dev/null || fail "${step}: no confirmed missing state"
        id="$(jq -er '.instance_id | select(type == "string" and length > 0)' <<< "${_scenario_confirmed_row}")" \
            && ts="$(jq -er '.confirmations.state.confirmed_at | select(type == "string" and length > 0)' <<< "${_scenario_confirmed_row}")" \
            || fail "${step}: the confirmation names no instance or time"
        source=confirmation
        prior="${_scenario_confirmed_prior}"
    else
        id="$(jq -er '.instance_id // ""' <<< "${tick}" 2> /dev/null)" \
            && source="$(jq -er '.source // ""' <<< "${tick}")" && ts="$(jq -er '.ts // ""' <<< "${tick}")" \
            || fail "${step}: the tick is not one trail record: ${tick}"
        [[ -n "${id}" && -n "${ts}" ]] || fail "${step}: the tick names no instance id or ts: ${tick}"
        prior="$(jq -r '.prior_state // ""' <<< "${tick}")"
        [[ "${source}" == ad_recovery || "${source}" == ad_find_missing ]] \
            || fail "${step}: the tick's source is '${source}', not ad_recovery or ad_find_missing: ${tick}"
    fi
    tick_ms="$(date -u -d "${ts}" +%s%3N 2> /dev/null)" && [[ "${tick_ms}" =~ ^[0-9]+$ ]] \
        || fail "${step}: the tick's ts '${ts}' does not read as a time"
    _scenario_query_prep "${step}"
    _scenario_read_log "${step}" "${SCENARIO_AD_SHIM_LOG}" lines
    # Index the ORIGINAL complete prefix, not a window or call-only rows.
    # Main-log consumers and their physical marks never read the sidecar.
    for i in "${!lines[@]}"; do
        offset=$(( offset + ${#lines[i]} + 1 ))
        offsets[i]="${offset}"
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        call_keys["${offset}"]="${_L_PID}"$'\t'"${_L_PPID}"$'\t'"${_L_US}"
    done
    # shellcheck disable=SC2031 # the caller-selected log, as in the main read above
    if { mapfile end_lines < "${SCENARIO_AD_SHIM_LOG}.ends"; } 2> /dev/null; then
        for end_line in "${end_lines[@]}"; do
            [[ "${end_line}" == *$'\n' ]] || continue # append still in flight
            end_line="${end_line%$'\n'}"
            end_text="${end_line#*$'\t'}"; end_text="${end_text%%$'\t'*}"
            # Bound decimal sizes before arithmetic; corrupted metadata must
            # not overflow into an apparently early end. No sidecar eval.
            if [[ ! "${end_text}" =~ ^[0-9]{1,12}\.[0-9]{6}$ ]] \
                || ! _scenario_split_line "${end_line}" \
                || [[ "${_L_KIND}" != end-v1 || ! "${_L_PID}" =~ ^[1-9][0-9]{0,17}$ \
                    || ! "${_L_PPID}" =~ ^[1-9][0-9]{0,9}$ || ! "${_L_PARENT}" =~ ^[0-9]{1,10}$ \
                    || ! "${_L_RAW_WORDS}" =~ ^[0-9]{1,12}\.[0-9]{6}$ ]]; then
                end_bounds=() # unusable complete snapshot: retain every call
                break
            fi
            offset="${_L_PID}"; end_us="${_L_US}"
            _scenario_to_us "${_L_RAW_WORDS}"
            end_key="${_L_PPID}"$'\t'"${_L_PARENT}"$'\t'"${_SCENARIO_US}"
            [[ "${call_keys[${offset}]:-}" == "${end_key}" ]] || continue
            (( end_us >= _SCENARIO_US )) || continue
            if [[ -n "${end_seen[${offset}]:-}" ]]; then
                unset "end_bounds[${offset}]" # duplicate completion is not proof
            else
                end_bounds["${offset}"]="${end_us}"
            fi
            end_seen["${offset}"]=1
        done
    fi
    for i in "${!lines[@]}"; do
        _scenario_in_window "$(( i + 1 ))" "${from}" "${through}" || continue
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        (( _L_US < (tick_ms + 1) * 1000 )) || continue
        [[ -z "${by_us}" ]] || (( _L_US <= by_us )) || continue
        ended="${end_bounds[${offsets[i]}]:-}"
        [[ -z "${ended}" ]] || (( ended >= tick_ms * 1000 )) || continue
        _scenario_decode_words
        _scenario_ad_verb
        _scenario_ad_id
        case "${source}:${_L_VERB}" in
            ad_find_missing:find-missing | ad_find_missing:sweep | confirmation:find-missing | confirmation:sweep) ;;
            ad_recovery:list | confirmation:list) _scenario_mark_list_selects "${id}" "${prior}" || continue ;;
            ad_recovery:status | ad_recovery:get | ad_recovery:pause | confirmation:status | confirmation:get | confirmation:pause)
                [[ "${_L_ID}" == "${id}" ]] || continue ;;
            *) continue ;;
        esac
        role=other
        _scenario_role_at "${_L_PPID}" "${_L_US}" && role=cscb
        [[ "${role}" == cscb ]] || other="${_L_PPID}"
        parents["${_L_PPID}"]=1
        row_text="$(( i + 1 ))"$'\t'"$(_scenario_us_text "${_L_US}")"$'\t'"${_L_PPID}"$'\t'"${_L_VERB}"$'\t'"${role}"
        [[ "${source}" != confirmation ]] || row_text+=$'\t'"${_L_PID}"$'\t'"${ended:--}"
        found+=("${row_text}")
    done
    (( ${#found[@]} > 0 )) || return 1
    if [[ -n "${other}" ]] && (( ${#parents[@]} > 1 )); then
        fail "${step}: ambiguous mark of ${id}: eligible calls from parents ${!parents[*]}, ${other} not CSCB's, may overlap (end records do not exclude them)"
    fi
    printf '%s\n' "${found[@]}"
}

# Match each key to the exact shim invocation, through the first success.
# AD caller_pid is os.Getpid() inside its CLI, not the CSCB server PID.
# Rows must carry with-pid field 7; its parent still has to be the server.
# The millisecond trail timestamp represents [ts, ts + 1 ms), so compare
# that interval with the invocation and the next key under its lifecycle lease.
# Other clients can read the same persona concurrently; those reads do not
# bound a key result.
# Keep event write order, reject duplicates/missing results, and never match
# a different operation, instance or merely some child of the server.
_scenario_reconnect_outcomes() {
    jq -e -c -s --arg rows "$2" --arg server "$1" '
        def stamp: .ts | capture("^(?<whole>[^.]+)\\.(?<fraction>[0-9]+)Z$") |
            ((.whole + "Z" | fromdateiso8601) + (("0." + .fraction) | tonumber));
        . as $events |
        ($rows | split("\n") | map(select(length > 0) | split("\t")) |
            map(select(.[3] == "send-keys"))) as $calls |
        def keys($i; $last; $found):
            if $i >= ($calls | length) then error("no successful key")
            else $calls[$i] as $call |
                if ($call | length) != 7 or $call[2] != $server or
                    ($call[6] | test("^[0-9]+$") | not) then error("unproven invocation") else
                ($events | to_entries | map(select(
                    .value.event == "ad.send_keys.called" and
                    .value.instance_id == $call[4] and
                    .value.caller_pid == ($call[6] | tonumber) and
                    ((.value | stamp) + 0.001 > ($call[1] | tonumber)) and
                    (if $i + 1 < ($calls | length) then
                        (.value | stamp) <= ($calls[$i + 1][1] | tonumber)
                     else true end)))) as $matches |
                if ($matches | length) != 1 or $matches[0].key <= $last then
                    error("missing, duplicate or reordered key result")
                else $matches[0] as $match |
                    ($found + [$match.value]) as $next |
                    if $match.value.outcome == "ok" then $next
                    else keys($i + 1; $match.key; $next) end
                end end
            end;
        keys(0; -1; [])
    ' <<< "$3" 2>/dev/null
}

# AD Manual input ownership: a manual not_started call attempted no input.
# The trail has only the error name. Bind CSCB's decoded no-input fact to
# this persona, operation and result-to-next-key interval, never just an error
# name. A log timestamp covers a whole millisecond: require that whole interval
# before the next invocation. Ambiguous/duplicate facts fail closed.
_scenario_reconnect_proofs() {
    jq -c --arg rows "$1" --rawfile log "$3" '
        def stamp: capture("^(?<whole>[^.]+)\\.(?<fraction>[0-9]+)Z$") |
            ((.whole + "Z" | fromdateiso8601) + (("0." + .fraction) | tonumber));
        ($rows | split("\n") | map(split("\t")) | map(select(.[3] == "send-keys"))) as $calls |
        ($log | split("\n") | to_entries | map(. as $line |
            try (.value | capture("^\\[(?<ts>[^]]+)\\] \\[slack\\] reconnect: .* \\(key=(?<persona>[a-z0-9_]+)\\) outcome=not_started step=(?<step>text|enter) next=read-before-retry(?: state=[a-z_]+)? — no input attempted for this call; read AD before retry$") |
                . + {line: ($line.key + 1), text: $line.value, at: (.ts | stamp)}) catch empty)) as $proofs |
        to_entries | map(. as $record | . + {proofs:
            [ $proofs[] | select(
                ("cscb_" + .persona) == $record.value.instance_id and
                .step == (if $record.key == 0 then "text" else "enter" end) and
                .at >= ($record.value.ts | stamp) and
                ($record.key + 1) < ($calls | length) and
                (.at + 0.001) <= ($calls[$record.key + 1][1] | tonumber)
            ) ]})
    ' <<< "$2"
}

# _scenario_assert_reconnect_rows <step> <server-pid> <delay-ms> <rows>:
# inspect an already-filtered ad_cscb_calls table for one persona/window.
# AD row guards, text with no_enter, and delayed Enter. Optional fifth arg:
# AD send_keys.called records for the complete uncertain recovery attempt.
# Every retry must have its own waiting/invocation/id/outcome record; only the
# final Enter may succeed. Automatic reconnects
# must never inspect screen contents or send an expected pane hash.
_scenario_assert_reconnect_rows() {
    local step="$1" server="$2" delay="$3" rows="$4" outcomes="${5:-}" recovery="${5+x}"
    local pos time parent verb id args invocation words=() i text key no_enter sends=0 typed_at=0 instance="" last_key_at=0
    while IFS=$'\t' read -r pos time parent verb id args invocation; do
        [[ -n "${pos}" ]] || continue
        if (( sends > 0 )) && [[ "${verb}" == spawn || "${verb}" == resume || "${verb}" == kill ]]; then
            fail "${step}: reconnect recovery changed the launch"
        fi
        [[ "${verb}" == read-pane || "${verb}" == send-keys ]] || continue
        [[ "${parent}" == "${server}" ]] || fail "${step}: ${verb} has parent ${parent}, not server ${server}"
        instance="${instance:-${id}}"
        [[ -n "${id}" && "${id}" == "${instance}" ]] || fail "${step}: reconnect recovery changed the instance"
        _scenario_eval_words words "${args}" || fail "${step}: cannot decode ${verb} arguments"
        text=""
        key=""
        no_enter=0
        for (( i = 0; i < ${#words[@]}; i++ )); do
            case "${words[i]}" in
                --text) text="${words[i + 1]:-}" ;;
                --key) key="${words[i + 1]:-}" ;;
                --no-enter) no_enter=1 ;;
                --allow-pending|--allow-pending=*|--expect-pane-sha256|--expect-pane-sha256=*)
                    fail "${step}: ${verb} bypasses the ordinary dialog guard: ${args}"
                    ;;
            esac
        done
        if [[ "${verb}" == read-pane ]]; then
            fail "${step}: automatic reconnect read a pane"
        fi
        _scenario_to_us "${time}" || fail "${step}: invalid key timestamp ${time}"
        (( _SCENARIO_US >= last_key_at )) || fail "${step}: reconnect keys are out of order"
        last_key_at="${_SCENARIO_US}"
        sends=$(( sends + 1 ))
        if (( sends == 1 )); then
            [[ "${text}" == '/mcp reconnect '?* && -z "${key}" && "${no_enter}" == 1 ]] \
                || fail "${step}: first reconnect key is not no_enter text: ${args}"
            typed_at="${_SCENARIO_US}"
        elif (( sends == 2 )) || [[ -n "${recovery}" ]]; then
            [[ "${key}" == Enter && -z "${text}" && "${no_enter}" == 0 ]] \
                || fail "${step}: second reconnect key is not Enter alone: ${args}"
            (( _SCENARIO_US - typed_at >= delay * 1000 )) \
                || fail "${step}: reconnect Enter came before ${delay} ms"
        else
            fail "${step}: more than one reconnect text/Enter pair in the window"
        fi
    done <<< "${rows}"
    if [[ -z "${recovery}" ]]; then
        (( sends == 2 )) || fail "${step}: reconnect has ${sends} key calls, not text then Enter"
    else
        (( sends >= 2 )) || fail "${step}: recovery has no originating text and Enter"
        local matched checked clause bad log=/dev/null
        _SCENARIO_RECONNECT_MATCHED=unavailable
        matched="$(_scenario_reconnect_outcomes "${server}" "${rows}" "${outcomes}")" \
            || fail "${step}: recovery lacks exact AD invocation/outcome evidence"
        _SCENARIO_RECONNECT_MATCHED="${matched}"
        [[ -z "${SLACK_STATE_DIR:-}" || ! -r "${SLACK_STATE_DIR}/server.log" ]] || log="${SLACK_STATE_DIR}/server.log"
        checked="$(_scenario_reconnect_proofs "${rows}" "${matched}" "${log}")" \
            || fail "${step}: recovery clause=prior_refusals: cannot read no-input proof"
        # Each clause has its own verdict and violating records. Keep every
        # original guard, including waiting on refused calls and allow_pending.
        for clause in length event instance_id row_state allow_pending final_ok prior_refusals; do
            bad="$(jq -c --arg clause "${clause}" --arg id "${instance}" --argjson n "${sends}" '
                . as $all |
                if $clause == "length" then
                    (if length == $n then [] else . + [{key: null, value: {outcome: "record count \(length), expected \($n)"}}] end)
                elif $clause == "event" then map(select(.value.event != "ad.send_keys.called"))
                elif $clause == "instance_id" then map(select(.value.instance_id != $id))
                elif $clause == "row_state" then map(select(.value.row_state != "waiting"))
                elif $clause == "allow_pending" then map(select(.value.allow_pending != false))
                elif $clause == "final_ok" then [.[-1] | select(.value.outcome != "ok")]
                else .[0:-1] | map(select(.value.outcome != "ErrTmuxUnresponsive" and
                    (.value.outcome != "ErrSubmissionUnconfirmed" or (.proofs | length) != 1 or
                     (.proofs[0].line as $line | [$all[] | .proofs[] | select(.line == $line)] | length) != 1)))
                end |
                map({index: .key, caller_pid: .value.caller_pid, ts: .value.ts,
                    outcome: .value.outcome, row_state: .value.row_state})
            ' <<< "${checked}")" || fail "${step}: recovery clause=${clause}: cannot evaluate records"
            if [[ "${bad}" != '[]' ]]; then
                printf 'recovery violating records: %s\nmatched: %s\n' "${bad}" "${matched}"
                fail "${step}: recovery clause=${clause}"
            fi
        done
        jq -r '.[0:-1][] | select(.value.outcome == "ErrSubmissionUnconfirmed") |
            "accepted busy-lock not_started persona=\(.proofs[0].persona) record_index=\(.key) proving_log_line=\(.proofs[0].line): \(.proofs[0].text)"' <<< "${checked}"
    fi
}

# True when `ad_cscb_calls <instance-id>` holds at least <min> rows of <verb>;
# sets _SCENARIO_FOUND to how many it holds.
_scenario_ad_cscb_at_least() {
    local out
    out="$(_scenario_cscb_ad_rows wait_for_ad_cscb_call "$1" "$2" - -)" || return 1
    _SCENARIO_FOUND=0
    [[ -z "${out}" ]] || _SCENARIO_FOUND="$(wc -l <<< "${out}" | tr -d ' ')"
    (( _SCENARIO_FOUND >= $3 ))
}

wait_for_ad_cscb_call() {
    local id="${1:-}" verb="${2:-}" min="${3:-}" timeout_s="${4:-}"
    local step="${5:-no ${min} CSCB ${verb} call(s) naming ${id}}"
    [[ -n "${id}" && "${id}" != '*' && -n "${verb}" ]] \
        || fail "wait_for_ad_cscb_call: takes <instance-id> <verb> <min-count> <timeout-s> [<step>]"
    [[ "${min}" =~ ^[0-9]+$ ]] || fail "${step}: count '${min}' is not a whole number"
    _scenario_check_timeout "${timeout_s}" "${step}"
    _SCENARIO_FOUND=0
    _scenario_poll_until "${timeout_s}" _scenario_ad_cscb_at_least "${id}" "${verb}" "${min}" \
        || fail "${step} (not within ${timeout_s}s; found ${_SCENARIO_FOUND})"
}

ad_cscb_verb_between() {
    local verb="${1:-}" from="${2:-}" to="${3:-}"
    [[ -n "${verb}" ]] || fail "ad_cscb_verb_between: no verb given"
    _scenario_check_mark ad_cscb_verb_between "<from-mark>" "${from}"
    _scenario_check_mark ad_cscb_verb_between "<to-mark>" "${to}"
    _scenario_cscb_ad_rows ad_cscb_verb_between "" "${verb}" "${from}" "${to}"
}

# The tmux commands `tmux_shim_targets` reports, one per line: the name, its
# alias (`-` for none), the shortest prefix tmux takes for it unambiguously,
# and the flags that take an argument (tmux 3.2a to 3.4; send-keys' -c
# <target-client> came in 3.4).
_SCENARIO_TMUX_ACTING_COMMANDS=(
    'capture-pane capturep 2 bESt'
    'pipe-pane pipep 2 t'
    'send-keys send 6 cNt'
    'send-prefix - 6 t'
    'paste-buffer pasteb 2 bst'
    'kill-session - 8 t'
    'kill-window killw 6 t'
    'kill-pane killp 6 t'
    'respawn-pane respawnp 9 cet'
    'respawn-window respawnw 9 cet'
)

# _scenario_tmux_command_target <word> [<arg>...]: when <word> is one of the
# acting commands and its options (read as getopt reads them: up to the first
# word that is not an option, or `--`) give -t, add `<command> SEP <value>` to
# _T_HITS.
_scenario_tmux_command_target() {
    local word="$1" spec name alias min flags cmd="" takes="" a j c value="" have=0
    shift
    for spec in "${_SCENARIO_TMUX_ACTING_COMMANDS[@]}"; do
        read -r name alias min flags <<< "${spec}"
        if [[ "${word}" == "${name}" || "${word}" == "${alias}" ]] \
            || { (( ${#word} >= min )) && [[ "${name}" == "${word}"* ]]; }; then
            cmd="${name}"
            takes="${flags}"
            break
        fi
    done
    [[ -n "${cmd}" ]] || return 0
    while (( $# > 0 )); do
        a="$1"
        shift
        [[ "${a}" != -- ]] || break
        [[ "${a}" == -?* ]] || break
        for (( j = 1; j < ${#a}; j++ )); do
            c="${a:j:1}"
            [[ "${takes}" == *"${c}"* ]] || continue
            if (( j + 1 < ${#a} )); then
                value="${a:j+1}"
            elif (( $# > 0 )); then
                value="$1"
                shift
            else
                value=""
            fi
            if [[ "${c}" == t ]]; then
                have=1
                break 2
            fi
            break
        done
    done
    if (( have )) && [[ -n "${value}" ]]; then
        _T_HITS+=("${cmd}${SCENARIO_SEP}${value}")
    fi
    return 0
}

# Set _T_HITS from _L_WORDS (one tmux call's argv): each acting command of
# the call that gives a target, after tmux's global options, the call's
# chained commands split as tmux-shim.sh splits them.
_scenario_tmux_hits() {
    local n=${#_L_WORDS[@]} i=0 j a next cmd=()
    _T_HITS=()
    while (( i < n )); do
        a="${_L_WORDS[i]}"
        if [[ "${a}" == -- ]]; then
            i=$(( i + 1 ))
            break
        fi
        [[ "${a}" == -?* ]] || break
        next=0
        for (( j = 1; j < ${#a}; j++ )); do
            case "${a:j:1}" in
                c | f | L | S | T)
                    (( j + 1 == ${#a} )) && next=1
                    break
                    ;;
            esac
        done
        i=$(( i + 1 + next ))
    done
    for (( ; i < n; i++ )); do
        a="${_L_WORDS[i]}"
        if [[ "${a}" == *';' && "${a}" != *'\;' ]]; then
            a="${a%;}"
            [[ -z "${a}" ]] || cmd+=("${a}")
            (( ${#cmd[@]} == 0 )) || _scenario_tmux_command_target "${cmd[@]}"
            cmd=()
        else
            cmd+=("${a}")
        fi
    done
    (( ${#cmd[@]} == 0 )) || _scenario_tmux_command_target "${cmd[@]}"
    return 0
}

# _scenario_tmux_names <value> <target>: true when the -t <value> names
# <target> (see `tmux_shim_targets` in the header).
_scenario_tmux_names() {
    local v="$1" t="$2" s w
    if [[ "${t}" == %* ]]; then
        [[ "${v}" == "${t}" ]]
        return
    fi
    [[ "${v}" != %* ]] || return 1
    if [[ "${t}" == @* ]]; then
        # The window part: after the first `:` (the whole value when it has
        # none), up to its first `.`.
        w="${v#*:}"
        [[ "${w%%.*}" == "${t}" ]]
        return
    fi
    s="${v%%:*}"
    [[ "${v}" == *:* ]] || s="${s%%.*}"
    if [[ "${t}" == \$* ]]; then
        [[ "${s}" == "${t}" ]]
        return
    fi
    [[ "${s}" == "=${t}" || "${s}" == "${t}" ]] && return 0
    [[ -n "${s}" && "${s}" != [=\$@%]* && "${t}" == "${s}"* ]]
}

tmux_shim_targets() {
    local target="${1:-}" from="${2:--}" to="${3:--}" step=tmux_shim_targets lines=() i hit
    [[ -n "${target}" ]] || fail "${step}: no session name, session id, window id or pane id given"
    _scenario_check_mark "${step}" "<from-mark>" "${from}"
    _scenario_check_mark "${step}" "<to-mark>" "${to}"
    [[ "${SCENARIO_FMK}" == 1 ]] || fail "${step}: the tmux shim is for fmk scripts only"
    _scenario_read_log "${step}" "${SCENARIO_TMUX_SHIM_LOG}" lines
    for i in "${!lines[@]}"; do
        _scenario_in_window "$(( i + 1 ))" "${from}" "${to}" || continue
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_decode_words
        _scenario_tmux_hits
        for hit in ${_T_HITS[@]+"${_T_HITS[@]}"}; do
            _scenario_tmux_names "${hit#*"${SCENARIO_SEP}"}" "${target}" || continue
            printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$(( i + 1 ))" "$(_scenario_us_text "${_L_US}")" "${_L_PPID}" \
                "${hit%%"${SCENARIO_SEP}"*}" "${hit#*"${SCENARIO_SEP}"}" "${_L_RAW_WORDS}"
        done
    done
}

slack_posts() {
    local channel="${1:-}" record="${2:-${SCENARIO_SLACK_RECORD:-}}"
    [[ -n "${channel}" ]] || fail "slack_posts: no channel given"
    [[ -n "${record}" && -f "${record}" ]] \
        || fail "slack_posts: the Slack stub's record '${record}' is not a file (pass it, or set SCENARIO_SLACK_RECORD)"
    jq -j --arg c "${channel}" \
        'select(.event == "api" and .method == "chat.postMessage" and .channel == $c) | (.text // "") + "\u0000"' \
        "${record}" || fail "slack_posts: jq could not read ${record}"
}

# Deliberate pre-0.12 trail contract: mixed upgrade logs carry either id key.
ad_trail_events() {
    local event="${1:-}" id="${2:-}" step trail
    step="ad_trail_events ${event}${id:+ ${id}}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    [[ -n "${event}" ]] || fail "${step}: no event named"
    trail="${SCENARIO_AD_ROOT}/ad-trail.jsonl"
    [[ -f "${trail}" ]] || return 0
    jq -c -R --arg e "${event}" --arg id "${id}" \
        'fromjson? | select(type == "object" and .event == $e and ($id == "" or (.instance_id // .claude_instance_id) == $id))' \
        "${trail}" || fail "${step}: jq could not read ${trail}"
}

ad_missing_tick() {
    local id="${1:-}" after="${2:-0}" out
    [[ -n "${id}" ]] || fail "ad_missing_tick: no instance id given"
    [[ "${after}" =~ ^[0-9]+$ ]] || fail "ad_missing_tick ${id}: '${after}' is not milliseconds since the epoch"
    out="$(ad_trail_events ad.find_missing.tick "${id}")" || exit 1
    [[ -n "${out}" ]] || return 1
    out="$(jq -c -s --argjson after "${after}" '
        map(select(.new_state == "missing")
            | select((.ts | capture("^(?<s>[^.]+?)(\\.(?<f>[0-9]+))?Z$")) as $t
                | (($t.s + "Z") | fromdateiso8601) * 1000 + ((($t.f // "0") + "000")[0:3] | tonumber) >= $after))
        | first // empty' <<< "${out}")" \
        || fail "ad_missing_tick ${id}: jq could not read the ticks"
    [[ -n "${out}" ]] || return 1
    printf '%s\n' "${out}"
}

# Strict UTC millisecond timestamps; never interpret a missing stamp as now.
ad_mark_time_ms() {
    [[ "$1" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$ ]] \
        || fail "pending mark: invalid UTC millisecond timestamp"
    date -u -d "$1" +%s%3N || fail "pending mark: invalid timestamp"
}

# Only ESRCH or a zombie proves a CLI cannot publish more audit bytes.
# Live, reused or inaccessible PIDs stay uncertain.
ad_mark_producer_gone() {
    require_ci_image ad_mark_producer_gone
    require_scenario_home ad_mark_producer_gone
    python3 - "$1" << 'PY'
import errno, os, sys
pid = int(sys.argv[1])
try:
    os.kill(pid, 0)
except OSError as error:
    sys.exit(0 if error.errno == errno.ESRCH else 1)
try:
    with open(f"/proc/{pid}/stat") as source:
        state = source.read().rsplit(")", 1)[1].split()[0]
except (OSError, IndexError):
    sys.exit(1)
sys.exit(0 if state == "Z" else 1)
PY
}

# Input is ad_confirmed_mark_callers' seven-column projection. An exact
# completion pair proves exit; otherwise probe without signalling the CLI.
ad_mark_producers_finished() {
    require_ci_image ad_mark_producers_finished
    require_scenario_home ad_mark_producers_finished
    local pos time parent verb role pid ended
    while IFS=$'\t' read -r pos time parent verb role pid ended; do
        [[ "${pid}" =~ ^[1-9][0-9]*$ ]] || fail 'pending mark: candidate has no CLI PID'
        [[ "${ended}" != - ]] || ad_mark_producer_gone "${pid}" || return 1
    done <<< "$1"
}

# Retain state-bearing ticks before validating their expected values. Wrong
# state/reason/source and duplicates must not turn into an absent record.
ad_pending_mark_ticks() {
    require_ci_image ad_pending_mark_ticks
    require_scenario_home ad_pending_mark_ticks
    local id="$1" after="$2" ticks
    [[ "${after}" =~ ^[0-9]+$ ]] || fail 'pending mark: invalid lower time bound'
    ticks="$(ad_trail_events ad.find_missing.tick "${id}")" || exit 1
    jq -c --argjson after "${after}" '
        def ms: .ts | if type != "string" then error("missing timestamp") else . end |
            if test("^[^.]+\\.[0-9]{3}Z$") then . else error("invalid timestamp") end |
            capture("^(?<s>[^.]+)\\.(?<f>[0-9]{3})Z$") |
            ((.s + "Z" | fromdateiso8601) * 1000 + (.f | tonumber));
        select(.prior_state != null or .new_state != null or .reconciliation_reason == "tmux_name_held") |
        select(ms >= $after)' <<< "${ticks}" || fail 'pending mark: malformed state-bearing tick'
}

# ---------------------------------------------------------------------------
# The Slack stub's pushes and the stub MCP session's records (both modes;
# harness additions)
# ---------------------------------------------------------------------------

# The stub MCP session's records of a working directory, in the client's
# directory: `<prefix><key><suffix>` (fixtures/stub-mcp-session.ts
# DELIVERIES_PREFIX, REQUESTS_PREFIX, RESULTS_PREFIX and RECORD_SUFFIX).
SCENARIO_STUB_DELIVERIES_PREFIX=stub-mcp-deliveries.
SCENARIO_STUB_REQUESTS_PREFIX=stub-mcp-requests.
SCENARIO_STUB_RESULTS_PREFIX=stub-mcp-results.
SCENARIO_STUB_RECORD_SUFFIX=.jsonl

# Bound on a push's request to the Slack stub, in seconds.
SCENARIO_SLACK_PUSH_S=10

# Bound on a tool call's result line, in seconds.
SCENARIO_STUB_CALL_S=30

# The most bytes a request line may take, its newline included: less than the
# 4096-byte buffer bash's printf fills before it writes, so the line reaches
# the request file in one write.
SCENARIO_STUB_REQUEST_MAX_BYTES=4000

# A tool call's arguments file, for arguments too long for one request line:
# `<prefix><key>.<request id><suffix>` in SCENARIO_STUB_DIR, at most this many
# bytes, newline included (fixtures/stub-mcp-session.ts ARGUMENTS_PREFIX,
# ARGUMENTS_SUFFIX and ARGUMENTS_FILE_MAX_BYTES). Well below the kernel's
# 128 KiB bound on one argument, which every jq call here passes them in.
SCENARIO_STUB_ARGUMENTS_PREFIX=stub-mcp-arguments.
SCENARIO_STUB_ARGUMENTS_SUFFIX=.json
SCENARIO_STUB_ARGUMENTS_MAX_BYTES=65536

# _scenario_check_stub_url <step>: fail, with the reason, unless
# SCENARIO_SLACK_STUB_URL is exactly `http://127.0.0.1:<port>` (a port from 1
# to 65535, never 3100).
_scenario_check_stub_url() {
    local step="$1" re='^http://127\.0\.0\.1:([1-9][0-9]{0,4})$' port
    [[ -n "${SCENARIO_SLACK_STUB_URL:-}" ]] \
        || fail "${step}: SCENARIO_SLACK_STUB_URL is unset: set it to the Slack stub's base URL, http://127.0.0.1:<port>, once the stub's ready file exists"
    [[ "${SCENARIO_SLACK_STUB_URL}" =~ ${re} ]] \
        || fail "${step}: refused: SCENARIO_SLACK_STUB_URL '${SCENARIO_SLACK_STUB_URL}' is not http://127.0.0.1:<port>"
    port="${BASH_REMATCH[1]}"
    (( port <= 65535 )) || fail "${step}: refused: SCENARIO_SLACK_STUB_URL names port ${port}, above 65535"
    (( port != 3100 )) || fail "${step}: refused: SCENARIO_SLACK_STUB_URL names port 3100, the container's own server, not the Slack stub"
}

# _scenario_stub_dir <step>: print the real path of SCENARIO_STUB_DIR; fail,
# with the reason, unless it is set, under SCENARIO_ROOT as written and by
# real path, a directory, and holds a copy of the MCP session client.
_scenario_stub_dir() {
    local step="$1" client="${SCENARIO_STUB_MCP_SRC##*/}" real_root real_dir
    [[ -n "${SCENARIO_STUB_DIR:-}" ]] \
        || fail "${step}: SCENARIO_STUB_DIR is unset: set it to the directory holding the stub and its copy of ${client} (SCENARIO_BIN in fmk mode)"
    [[ -n "${SCENARIO_ROOT:-}" && -d "${SCENARIO_ROOT}" ]] \
        || fail "${step}: refused: SCENARIO_ROOT '${SCENARIO_ROOT:-}' is not a directory"
    [[ "${SCENARIO_STUB_DIR}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "${step}: refused: SCENARIO_STUB_DIR ${SCENARIO_STUB_DIR} is not under SCENARIO_ROOT ${SCENARIO_ROOT}"
    real_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" \
        || fail "${step}: cannot resolve SCENARIO_ROOT ${SCENARIO_ROOT}"
    real_dir="$(realpath -e -- "${SCENARIO_STUB_DIR}" 2> /dev/null)" \
        || fail "${step}: refused: SCENARIO_STUB_DIR ${SCENARIO_STUB_DIR} does not exist"
    [[ "${real_dir}" == "${real_root}"/* ]] \
        || fail "${step}: refused: SCENARIO_STUB_DIR ${SCENARIO_STUB_DIR} resolves to ${real_dir}, which is not under SCENARIO_ROOT ${real_root}"
    [[ -d "${real_dir}" ]] || fail "${step}: refused: SCENARIO_STUB_DIR ${SCENARIO_STUB_DIR} is not a directory"
    # A copy, not a symlink: Bun runs a symlinked client from its target's
    # directory, and the client keeps its records beside the file Bun runs.
    [[ -f "${real_dir}/${client}" && ! -L "${real_dir}/${client}" ]] \
        || fail "${step}: refused: SCENARIO_STUB_DIR ${SCENARIO_STUB_DIR} holds no copy of the MCP session client ${client} (a regular file, not a symlink)"
    printf '%s\n' "${real_dir}"
}

# _scenario_stub_key <step> <dir>: print the record key of the working
# directory <dir> (fixtures/stub-mcp-session.ts, "The key"): the lowercase hex
# SHA-256 of its real path, hashed with no trailing newline. Fails unless
# <dir> is a directory under SCENARIO_ROOT, as written and by real path.
_scenario_stub_key() {
    local step="$1" dir="$2" real_root real_dir key
    [[ -n "${dir}" && "${dir}" == "${SCENARIO_ROOT}"/* ]] \
        || fail "${step}: refused: '${dir}' is not under SCENARIO_ROOT ${SCENARIO_ROOT}"
    [[ -d "${dir}" ]] || fail "${step}: ${dir} is not a directory"
    real_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" \
        || fail "${step}: cannot resolve SCENARIO_ROOT ${SCENARIO_ROOT}"
    real_dir="$(realpath -e -- "${dir}" 2> /dev/null)" || fail "${step}: cannot resolve ${dir}"
    [[ "${real_dir}" == "${real_root}"/* ]] \
        || fail "${step}: refused: ${dir} resolves to ${real_dir}, which is not under SCENARIO_ROOT ${real_root}"
    key="$(printf '%s' "${real_dir}" | sha256sum | cut -d ' ' -f 1)" \
        || fail "${step}: could not hash the real path of ${dir}"
    [[ "${key}" =~ ^[0-9a-f]{64}$ ]] || fail "${step}: the key of ${real_dir} reads '${key}', not 64 lowercase hex digits"
    printf '%s\n' "${key}"
}

slack_stub_push() {
    local expect_refused=0 label event flag body out status answer reason envelope_id step
    step="slack_stub_push ${1:-}"
    require_ci_image "${step}"
    if [[ "${1:-}" == --expect-refused ]]; then
        expect_refused=1
        shift
    fi
    (( $# >= 2 && $# <= 3 )) || fail "${step}: takes [--expect-refused] <label> <event-json> [<flag>]"
    label="$1"
    event="$2"
    flag="${3:-}"
    step="slack_stub_push ${label}"
    (( expect_refused == 0 )) || step="slack_stub_push --expect-refused ${label}"
    [[ -n "${label}" ]] || fail "${step}: no label given"
    _scenario_check_stub_url "${step}"
    jq -n -e --argjson e "${event}" '$e | type == "object"' > /dev/null 2>&1 \
        || fail "${step}: the event is not a JSON object"
    case "${flag}" in
        '')
            body="$(jq -c -n --arg l "${label}" --argjson e "${event}" '{label: $l, event: $e}')" \
                || fail "${step}: could not build the push"
            ;;
        omit)
            body="$(jq -c -n --arg l "${label}" --argjson e "${event}" \
                '{label: $l, event: $e, envelope: {omit: ["is_ext_shared_channel"]}}')" \
                || fail "${step}: could not build the push"
            ;;
        *)
            jq -n --argjson f "${flag}" 'true' > /dev/null 2>&1 \
                || fail "${step}: the flag '${flag}' is neither omit nor a JSON value"
            body="$(jq -c -n --arg l "${label}" --argjson e "${event}" --argjson f "${flag}" \
                '{label: $l, event: $e, envelope: {is_ext_shared_channel: $f}}')" \
                || fail "${step}: could not build the push"
            ;;
    esac
    # The answer's body, then a line holding its HTTP status (000 when nothing answered).
    out="$(curl -s --max-time "${SCENARIO_SLACK_PUSH_S}" -w '\n%{http_code}' -X POST \
        -H 'Content-Type: application/json' --data-binary "${body}" \
        "${SCENARIO_SLACK_STUB_URL}/_push" || true)"
    status="${out##*$'\n'}"
    answer="${out%$'\n'*}"
    [[ "${status}" =~ ^[0-9]{3}$ && "${status}" != 000 ]] \
        || fail "${step}: no answer from the Slack stub at ${SCENARIO_SLACK_STUB_URL} within ${SCENARIO_SLACK_PUSH_S} s"
    envelope_id="$(jq -r 'if type == "object" and .ok == true and (.envelope_id | type) == "string" then .envelope_id else empty end' \
        <<< "${answer}" 2> /dev/null || true)"
    reason="$(jq -r 'if type == "object" and (.error | type) == "string" then .error else empty end' \
        <<< "${answer}" 2> /dev/null || true)"
    if [[ "${status}" == 200 && -n "${envelope_id}" ]]; then
        (( expect_refused == 0 )) \
            || fail "${step}: the Slack stub sent the push to label ${label} (envelope ${envelope_id}); a refusal was expected"
        printf '%s\n' "${envelope_id}"
        return 0
    fi
    if (( expect_refused )); then
        [[ -n "${reason}" ]] \
            || fail "${step}: the Slack stub answered the push to label ${label} with HTTP ${status} and no reason"
        printf '%s\n' "${reason}"
        return 0
    fi
    fail "${step}: the Slack stub refused the push to label ${label} (HTTP ${status}: ${reason:-no reason given})"
}

stub_session_deliveries() {
    local dir="${1:-}" stub key file content step
    step="stub_session_deliveries ${dir}"
    require_ci_image "${step}"
    (( $# == 1 )) || fail "${step}: takes one argument, the working directory"
    stub="$(_scenario_stub_dir "${step}")" || exit 1
    key="$(_scenario_stub_key "${step}" "${dir}")" || exit 1
    file="${stub}/${SCENARIO_STUB_DELIVERIES_PREFIX}${key}${SCENARIO_STUB_RECORD_SUFFIX}"
    [[ -e "${file}" || -L "${file}" ]] || return 0
    [[ -f "${file}" && ! -L "${file}" ]] || fail "${step}: the delivery record ${file} is not a regular file"
    # The `x` keeps the record's last newline through the substitution.
    content="$(cat -- "${file}" && printf x)" || fail "${step}: could not read the delivery record ${file}"
    content="${content%x}"
    # Complete lines only: a line the client is appending is left for a later read.
    content="${content%"${content##*$'\n'}"}"
    printf '%s' "${content}"
}

stub_session_call() {
    local dir="${1:-}" tool="${2:-}" step
    step="stub_session_call ${dir} ${tool}"
    require_ci_image "${step}"
    (( $# == 3 )) || [[ $# == 4 && "$4" == arguments-file ]] || fail "${step}: takes <dir> <tool> <json-args> [arguments-file]"
    _scenario_stub_request "${dir}" tools/call "${tool}" "$3" "${@:4}"
}

stub_session_list_tools() {
    local step="stub_session_list_tools ${1:-}"
    require_ci_image "${step}"
    (( $# == 1 )) || fail "${step}: takes <dir>"
    _scenario_stub_request "$1" tools/list
}

# Shared bounded exchange. A method and a tool name are distinct fields;
# listing has no tool or arguments, and every tools/call validates both.
_scenario_stub_request() {
    local dir="${1:-}" method="${2:-}" tool="${3:-}" args="${4:-}" via="${5:-}" payload stub key requests results id line found deadline step argfile content
    step="stub session ${method} ${dir}${tool:+ ${tool}}"
    require_ci_image "${step}"
    case "${method}" in
        tools/call)
            (( $# == 4 )) || [[ $# == 5 && "${via}" == arguments-file ]] \
                || fail "${step}: takes <dir> tools/call <tool> <json-args> [arguments-file]"
            [[ "${tool}" =~ ^[A-Za-z0-9_.-]{1,128}$ ]] \
                || fail "${step}: '${tool}' is not a tool name (1 to 128 letters, digits, '_', '-' or '.')"
            jq -n -e --argjson a "${args}" '$a | type == "object"' > /dev/null 2>&1 \
                || fail "${step}: the arguments are not a JSON object"
            payload="$(jq -c -a -n --arg tool "${tool}" --argjson a "${args}" \
                '{method: "tools/call", tool: $tool, arguments: $a}')" || fail "${step}: could not build the tool request"
            ;;
        tools/list)
            (( $# == 2 )) || fail "${step}: takes <dir> tools/list"
            payload='{"method":"tools/list"}'
            ;;
        *) fail "${step}: unsupported stub method" ;;
    esac
    stub="$(_scenario_stub_dir "${step}")" || exit 1
    key="$(_scenario_stub_key "${step}" "${dir}")" || exit 1
    requests="${stub}/${SCENARIO_STUB_REQUESTS_PREFIX}${key}${SCENARIO_STUB_RECORD_SUFFIX}"
    results="${stub}/${SCENARIO_STUB_RESULTS_PREFIX}${key}${SCENARIO_STUB_RECORD_SUFFIX}"
    [[ ! -L "${requests}" && ! -L "${results}" ]] \
        || fail "${step}: refused: a record of ${dir} in ${stub} is a symlink"
    [[ ! -e "${requests}" || -f "${requests}" ]] || fail "${step}: the request file ${requests} is not a regular file"
    [[ ! -e "${results}" || -f "${results}" ]] || fail "${step}: the results record ${results} is not a regular file"
    # Unique in the scenario: the PID of the process making this call
    # (distinct between processes that run at once, a `$( … )` or other
    # subshell included), its clock to the microsecond (distinct between the
    # calls one process makes, and from a later process given the same PID)
    # and a random number.
    id="${SCENARIO_TAG}-${BASHPID}-${EPOCHREALTIME//[.,]/}-${RANDOM}"
    if [[ -f "${requests}" ]] && grep -qF -- "\"id\":\"${id}\"" "${requests}"; then
        fail "${step}: the request ID ${id} is already in ${requests}"
    fi
    if [[ "${via}" == arguments-file ]]; then
        # The arguments go whole into their own new file before the request
        # line names it, so the client never reads part of them. Neither the
        # file's content nor the arguments are ever printed.
        [[ "${id}" =~ ^[A-Za-z0-9_.-]{1,200}$ ]] || fail "${step}: the request ID ${id} cannot name an arguments file"
        argfile="${stub}/${SCENARIO_STUB_ARGUMENTS_PREFIX}${key}.${id}${SCENARIO_STUB_ARGUMENTS_SUFFIX}"
        [[ ! -e "${argfile}" && ! -L "${argfile}" ]] || fail "${step}: the arguments file ${argfile} already exists"
        content="$(jq -c -a -n --argjson a "${args}" '$a')" || fail "${step}: could not build the arguments file"
        (( ${#content} < SCENARIO_STUB_ARGUMENTS_MAX_BYTES )) \
            || fail "${step}: the arguments take ${#content} bytes; at most $(( SCENARIO_STUB_ARGUMENTS_MAX_BYTES - 1 )) fit an arguments file"
        ( set -C; printf '%s\n' "${content}" > "${argfile}" ) 2> /dev/null || fail "${step}: could not write the arguments file ${argfile}"
        payload="$(jq -c -a -n --arg tool "${tool}" --arg file "${argfile##*/}" \
            '{method: "tools/call", tool: $tool, arguments_file: $file}')" || fail "${step}: could not build the tool request"
    fi
    # ASCII only (-a), so the line's length is its size in bytes.
    line="$(jq -c -a -n --arg id "${id}" --argjson payload "${payload}" \
        '{id: $id} + $payload')" || fail "${step}: could not build the request line"
    (( ${#line} < SCENARIO_STUB_REQUEST_MAX_BYTES )) \
        || fail "${step}: the request line takes ${#line} bytes; at most $(( SCENARIO_STUB_REQUEST_MAX_BYTES - 1 )) reach the file in one write"
    # One append of the whole line in one write: the client reads only
    # complete lines, and no other writer's line lands inside this one.
    printf '%s\n' "${line}" >> "${requests}" || fail "${step}: could not append request ${id} to ${requests}"
    deadline=$(( $(_scenario_now_ms) + SCENARIO_STUB_CALL_S * 1000 ))
    while :; do
        if [[ -f "${results}" ]]; then
            found="$(jq -n -r -R --arg id "${id}" \
                'first(inputs | select((fromjson? | type == "object" and .id == $id) // false))' "${results}")" \
                || fail "${step}: jq could not read the results record ${results}"
            if [[ -n "${found}" ]]; then
                printf '%s\n' "${found}"
                return 0
            fi
        fi
        (( $(_scenario_now_ms) < deadline )) || break
        sleep "${SCENARIO_POLL_S}"
    done
    fail "${step}: no result line for request ${id} (tool ${tool}, working directory ${dir}) in ${results} within ${SCENARIO_STUB_CALL_S} s"
}

# ---------------------------------------------------------------------------
# fmk mode setup
# ---------------------------------------------------------------------------

# Print PATH without relative or empty entries and without every directory
# that holds an `agent-director`.
_scenario_path_without_ad() {
    local dirs=() keep=() dir
    IFS=: read -r -a dirs <<< "${PATH}"
    for dir in ${dirs[@]+"${dirs[@]}"}; do
        [[ "${dir}" == /* ]] || continue
        [[ -e "${dir}/agent-director" || -L "${dir}/agent-director" ]] && continue
        keep+=("${dir}")
    done
    local IFS=:
    printf '%s\n' "${keep[*]}"
}

_scenario_fmk_setup() {
    case "${SCENARIO_AD_START:=release}" in
        release | 0.10.0 | 0.17.0) ;;
        *) fail "SCENARIO_AD_START '${SCENARIO_AD_START}' is not release, 0.10.0 or 0.17.0" ;;
    esac
    SCENARIO_REAL_TMUX="$(command -v tmux || true)"
    [[ "${SCENARIO_REAL_TMUX}" == /* ]] || fail "tmux not on PATH (base image prerequisite)"
    command -v bun > /dev/null 2>&1 || fail "bun not on PATH (base image prerequisite)"
    [[ -f "${SCENARIO_FIXTURES}/stub-claude.sh" ]] \
        || fail "stub-claude fixture missing at ${SCENARIO_FIXTURES}/stub-claude.sh"

    SCENARIO_HOME="${SCENARIO_ROOT}/home"
    SCENARIO_BIN="${SCENARIO_ROOT}/bin"
    # The directory of the stub's MCP session records, which stub_session_deliveries
    # and stub_session_call read and write.
    SCENARIO_STUB_DIR="${SCENARIO_BIN}"
    mkdir -p "${SCENARIO_HOME}" "${SCENARIO_BIN}" "${SCENARIO_ROOT}/tmux" \
        || fail "could not create the scenario's HOME, bin and tmux directories"
    chmod 00700 "${SCENARIO_ROOT}/tmux" || fail "could not set the mode of ${SCENARIO_ROOT}/tmux"
    _scenario_place "${SCENARIO_FIXTURES}/stub-claude.sh" "${SCENARIO_BIN}/claude" "the stub claude"
    [[ -f "${SCENARIO_STUB_MCP_SRC}" ]] \
        || fail "stub MCP session client missing at ${SCENARIO_STUB_MCP_SRC}"
    _scenario_place "${SCENARIO_STUB_MCP_SRC}" "${SCENARIO_BIN}/${SCENARIO_STUB_MCP_SRC##*/}" "the stub's MCP session client"

    # The tmux shim, its real tmux, its mode (`log`) and its log, for the
    # CSCB processes' PATH only; the scenario's own shell keeps the real tmux.
    SCENARIO_TMUX_SHIM_DIR="${SCENARIO_ROOT}/tmux-shim"
    SCENARIO_TMUX_SHIM_BIN="${SCENARIO_TMUX_SHIM_DIR}/bin"
    SCENARIO_TMUX_SHIM_MODE_FILE="${SCENARIO_TMUX_SHIM_DIR}/mode"
    SCENARIO_TMUX_SHIM_LOG="${SCENARIO_TMUX_SHIM_DIR}/tmux-shim.log"
    [[ -f "${SCENARIO_TMUX_SHIM_SRC}" ]] && grep -qxF -- "${SCENARIO_TMUX_SHIM_MARKER}" "${SCENARIO_TMUX_SHIM_SRC}" \
        || fail "fmk setup: the tmux shim ${SCENARIO_TMUX_SHIM_SRC} is missing or carries no marker"
    mkdir -p "${SCENARIO_TMUX_SHIM_BIN}" || fail "fmk setup: could not create ${SCENARIO_TMUX_SHIM_BIN}"
    _scenario_place "${SCENARIO_TMUX_SHIM_SRC}" "${SCENARIO_TMUX_SHIM_BIN}/tmux" "fmk setup: the tmux shim"
    ln -s -- "${SCENARIO_REAL_TMUX}" "${SCENARIO_TMUX_SHIM_DIR}/tmux.real" \
        || fail "fmk setup: could not link the real tmux beside the tmux shim"
    tmux_shim_mode log

    # The CSCB process record, and what reading it needs: the script's own
    # command line (as the shims quote a parent's) and the clock of /proc.
    SCENARIO_CSCB_RECORD="${SCENARIO_ROOT}/cscb-processes"
    : > "${SCENARIO_CSCB_RECORD}" || fail "fmk setup: could not create ${SCENARIO_CSCB_RECORD}"
    local shell_argv=()
    mapfile -d '' -t shell_argv < "/proc/$$/cmdline" && (( ${#shell_argv[@]} > 0 )) \
        || fail "fmk setup: could not read the script's own command line"
    printf -v SCENARIO_SHELL_CMDLINE '%q ' "${shell_argv[@]}"
    SCENARIO_SHELL_CMDLINE="${SCENARIO_SHELL_CMDLINE% }"
    _SCENARIO_BTIME="$(sed -n 's/^btime //p' /proc/stat)"
    _SCENARIO_CLK_TCK="$(getconf CLK_TCK)"
    [[ "${_SCENARIO_BTIME}" =~ ^[0-9]+$ && "${_SCENARIO_CLK_TCK}" =~ ^[1-9][0-9]*$ ]] \
        || fail "fmk setup: could not read the boot time and clock tick from /proc/stat and getconf"

    export HOME="${SCENARIO_HOME}"
    export TMUX_TMPDIR="${SCENARIO_ROOT}/tmux"
    unset TMUX TMUX_PANE
    PATH="${SCENARIO_BIN}:$(_scenario_path_without_ad)"
    export PATH
    hash -r

    ! command -v agent-director > /dev/null 2>&1 \
        || fail "an agent-director is still on the scenario's PATH: $(command -v agent-director)"
    command -v bun > /dev/null 2>&1 || fail "bun dropped from the scenario's PATH"
    [[ "$(command -v claude || true)" == "${SCENARIO_BIN}/claude" ]] \
        || fail "claude resolves to '$(command -v claude || true)', not the stub ${SCENARIO_BIN}/claude"

    # shellcheck disable=SC2034 # read by the scripts that source this file
    _scenario_ad_contract "${SCENARIO_AD_START}"
    # The files the closing enforcement reads, whatever a script later sets
    # SCENARIO_TMUX_SHIM_LOG, SCENARIO_AD_SHIM_LOG or SCENARIO_CSCB_RECORD to.
    _SCENARIO_REAL_TMUX_SHIM_LOG="${SCENARIO_TMUX_SHIM_LOG}"
    _SCENARIO_REAL_AD_SHIM_LOG="${SCENARIO_AD_SHIM_LOG}"
    _SCENARIO_REAL_CSCB_RECORD="${SCENARIO_CSCB_RECORD}"
    if [[ "${SCENARIO_AD_START}" == 0.10.0 ]]; then
        install_ad_010 "fmk setup: install agent-director 0.10.0"
    else
        if [[ "${SCENARIO_AD_START}" == 0.17.0 ]]; then
            install_ad_legacy_displayed "fmk setup: install legacy displayed-state agent-director"
        else
            install_ad_release "fmk setup: install the release"
        fi
        [[ -f "${SCENARIO_AD_ROOT}/state.db" ]] \
            || fail "fmk setup: the release's install.sh made no store at ${SCENARIO_AD_ROOT}/state.db"
    fi
}

# ---------------------------------------------------------------------------
# Setup (runs on source)
# ---------------------------------------------------------------------------

[[ "${TEST_NAME}" =~ ^test-([0-9]+)- ]] \
    || fail "TEST_NAME '${TEST_NAME}' is not test-<N>-<name>"
_scenario_ad_contract release
SCENARIO_TAG="t${BASH_REMATCH[1]}"
export SCENARIO_TAG

command -v python3 > /dev/null 2>&1 || fail "python3 not on PATH (base image prerequisite)"
command -v curl > /dev/null 2>&1 || fail "curl not on PATH (base image prerequisite)"
[[ -x "${SCENARIO_CLI}" ]] \
    || fail "installed CLI ${SCENARIO_CLI} missing or not executable (Test 1 prerequisite)"

SCENARIO_ROOT="$(mktemp -d "/tmp/${TEST_NAME}.XXXXXX")" \
    || fail "could not create the scenario's scratch root"
export SCENARIO_ROOT
trap _scenario_cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "${TEST_NAME}" == *-fmk-* ]]; then
    SCENARIO_FMK=1
    _scenario_fmk_setup
elif [[ -n "${SCENARIO_AD_START:-}" ]]; then
    fail "SCENARIO_AD_START is for fmk scripts only (a TEST_NAME carrying -fmk-)"
fi

new_state_dir main
SCENARIO_PORT="$(free_port)"
export SCENARIO_PORT
if [[ "${SCENARIO_FMK}" == 1 ]]; then
    write_mcp_config "${SCENARIO_PORT}"
fi

# queue_accepted <persona-key>: durable accepted records only, normalized across compaction.
# Both modes: new_state_dir keeps SLACK_STATE_DIR under SCENARIO_ROOT; this
# read-only helper needs no scenario HOME in the shared-mode scripts.
queue_accepted() {
    require_ci_image "queue_accepted"
    local key="${1:-}" file
    [[ "${key}" =~ ^[a-z0-9_]+$ ]] || fail "queue_accepted: invalid persona key"
    file="${SLACK_STATE_DIR}/queue/${key}.jsonl"
    [[ -e "${file}" || -L "${file}" ]] || return 0
    [[ -f "${file}" && ! -L "${file}" ]] || fail "queue_accepted: not a regular queue file"
    jq -cS 'select(.v == 1 and .kind == "accepted" and .compact == null) | del(.attempt_high_watermark)' "${file}" \
        || fail "queue_accepted: could not read accepted queue records"
}

# Production-validated authority and byte-exact reviewed input. The optional
# applied comparison also requires the resolved applied settings to match;
# reviewed permits valid automatic channel changes independent of the input.
configuration_record_matches() {
    require_ci_image "configuration_record_matches"
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedConfigurationMatches "$1" "$2" "${3:-reviewed}"
}

# Safe applied-setting projection; neither reads pending config.json bytes.
configuration_applied_value() {
    require_ci_image "configuration_applied_value"
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedConfigurationValue "$1" "$2" "$3"
}

configuration_applied_is() {
    require_ci_image "configuration_applied_is"
    local value
    value="$(configuration_applied_value "$1" "$2" "$3")" || return 1
    [[ "${value}" == "$4" ]]
}

# Authenticated inventory is a separate prerequisite from agent/MCP readiness.
# Only scenarios testing the current membership feature call this helper.
_scenario_membership_complete() {
    require_ci_image "_scenario_membership_complete"
    local persona="$1" route="$2"
    curl -fsS --max-time 3 -H 'Content-Type: application/json' \
        --data "$(jq -cn --arg persona "${persona}" '{action:"read",persona:$persona}')" \
        "http://127.0.0.1:${SCENARIO_PORT}${route}" \
        | jq -e '.ok == true and .view.inventory.state == "complete"' > /dev/null 2>&1
}
wait_membership_complete() {
    require_ci_image "wait_membership_complete"
    local persona="$1" route
    route="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" MEMBERSHIP_READINESS_ROUTE)" || fail 'cannot print membership readiness route'
    wait_until 30 "authenticated inventory did not complete for ${persona}" _scenario_membership_complete "${persona}" "${route}"
}
# An applied live join or leave aborts any inventory scan and marks the
# inventory incomplete before its ACK. A first-page request after the event's
# push therefore begins a scan of the inventory then staged, and a complete
# status seen after it is that scan's or a later one's, never an earlier one's.
_scenario_membership_rescanned() {
    require_ci_image _scenario_membership_rescanned
    slack_stub_records api method=users.conversations "label=$2" \
        | jq -se --argjson mark "$3" 'any(.[]; .seq > $mark and .cursor == "")' > /dev/null || return 1
    _scenario_membership_complete "$1" "$4"
}
# wait_membership_rescan <persona> <label> <event-push-seq>
wait_membership_rescan() {
    require_ci_image wait_membership_rescan
    local route
    route="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" MEMBERSHIP_READINESS_ROUTE)" || fail 'cannot print membership readiness route'
    wait_until 30 "staged inventory was not rescanned for $1" _scenario_membership_rescanned "$1" "$2" "$3" "${route}"
}

# An explicit operator request precedes its separate rename confirmation.
# Wait for this exact request's generation in the server-written preview,
# or its durable cancellation. Retain submitted bytes across polling so a
# replaced request file cannot change which cancellation is being awaited.
configuration_request() {
    require_ci_image "configuration_request"
    require_scenario_state "configuration_request"
    local id="$1" action="$2"; shift 2
    local config="${SLACK_STATE_DIR}/config.json" request
    request="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" operatorReviewRequest "${config}" "${config}.last-applied" "${id}" "${action}" "$@")" \
        || fail 'cannot build the operator request'
    printf '%s' "${request}" > "${config}.request.tmp" || fail 'cannot write the operator request'
    mv -- "${config}.request.tmp" "${config}.request" || fail 'cannot publish the operator request'
    if [[ "${action}" == cancel ]]; then
        wait_until 30 'operator cancellation is not durably recorded and cleared' \
            bun "${SCENARIO_FIXTURES}/fmk-texts.ts" operatorReviewCancelled "${config}" "${config}.last-applied" "${request}"
    else
        wait_until 30 'operator request has no current pending review' \
            bun "${SCENARIO_FIXTURES}/fmk-texts.ts" operatorReviewPending "${config}" "${config}.last-applied" "${config}.pending" "${id}"
    fi
}

# Shared-mode scenarios retain the container HOME. This request-only guard
# fences every file the printer reads or the publisher writes to scratch state.
require_scenario_state() {
    local step="${1:-require_scenario_state}" real_root real_state name path
    [[ -n "${SCENARIO_ROOT:-}" && -d "${SCENARIO_ROOT}" ]] \
        || fail "${step}: refused: SCENARIO_ROOT is not a directory"
    [[ -n "${SLACK_STATE_DIR:-}" && "${SLACK_STATE_DIR}" == "${SCENARIO_ROOT}"/* && -d "${SLACK_STATE_DIR}" ]] \
        || fail "${step}: refused: state directory is not under SCENARIO_ROOT"
    real_root="$(realpath -e -- "${SCENARIO_ROOT}" 2> /dev/null)" \
        || fail "${step}: refused: cannot resolve SCENARIO_ROOT"
    real_state="$(realpath -e -- "${SLACK_STATE_DIR}" 2> /dev/null)" \
        || fail "${step}: refused: cannot resolve state directory"
    [[ "${real_state}" == "${real_root}"/* ]] \
        || fail "${step}: refused: state directory resolves outside SCENARIO_ROOT"
    for name in config.json config.json.last-applied config.json.pending config.json.request config.json.request.tmp; do
        path="${SLACK_STATE_DIR}/${name}"
        [[ ! -L "${path}" && ( ! -e "${path}" || -f "${path}" ) ]] \
            || fail "${step}: refused: request files must be regular files, never symlinks"
    done
}

# Pending requests/review history may advance; these applied facts may not.
configuration_application_preserved() {
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedApplicationPreserved "$@"
}

# Shared scenario values and Slack shapes. Pure builders do not source any
# production state; pushes still enter through the real Socket Mode router.
scenario_id() {
    require_ci_image scenario_id
    [[ "${1:-}" =~ ^[CGDUBTAF]$ && -n "${2:-}" ]] || fail 'scenario_id: takes kind and name'
    local digest
    digest="$(printf '%s\n%s' "${TEST_NAME}" "$2" | sha256sum)" || fail 'scenario_id: hash failed'
    printf '%s%s\n' "$1" "${digest:0:20}" | tr '[:lower:]' '[:upper:]'
}
scenario_ts() {
    require_ci_image scenario_ts
    (( $# == 0 )) || fail 'scenario_ts: takes no arguments; retain the result for paired events'
    local file="${SCENARIO_ROOT}/event-time-${SCENARIO_TAG}"
    _scenario_scratch_file "${file}"
    python3 - "${file}" <<'PY'
import fcntl, sys, time
with open(sys.argv[1], "a+") as stream:
    fcntl.flock(stream, fcntl.LOCK_EX)
    stream.seek(0)
    before = stream.read().strip()
    now = max(time.time_ns() // 1000, int(before) + 1 if before else 0)
    stream.seek(0)
    stream.truncate()
    stream.write(str(now))
    stream.flush()
    print(f"{now // 1000000}.{now % 1000000:06d}")
PY
}
scenario_text() {
    require_ci_image scenario_text
    printf '%s %s\n' "${TEST_NAME}" "$1"
}
scenario_mention_text() {
    require_ci_image scenario_mention_text
    printf '<@%s> %s\n' "$1" "${2:-${TEST_NAME}}"
}
scenario_broadcast_text() {
    require_ci_image scenario_broadcast_text
    [[ "$1" == here || "$1" == channel ]] || fail 'scenario_broadcast_text: expected here or channel'
    printf '<!%s> %s\n' "$1" "${2:-${TEST_NAME}}"
}
_scenario_channel_type() {
    require_ci_image _scenario_channel_type
    case "$1" in
        G*) printf 'group\n' ;;
        D*) printf 'im\n' ;;
        *) printf 'channel\n' ;;
    esac
}
slack_message_event() {
    require_ci_image slack_message_event
    local user="${4:-}" kind="${5-$(_scenario_channel_type "$1")}"
    [[ -n "${user}" ]] || user="$(scenario_id U human)" || exit 1
    jq -cn --arg c "$1" --arg text "$2" --arg ts "$3" --arg user "${user}" --arg kind "${kind}" \
        '{type:"message",channel:$c,text:$text,ts:$ts,user:$user} + (if $kind == "" then {} else {channel_type:$kind} end)'
}
slack_mention_event() {
    require_ci_image slack_mention_event
    slack_message_event "$1" "$2" "$3" "${4:-}" '' | jq -c '.type="app_mention"'
}
slack_reply_event() {
    require_ci_image slack_reply_event
    slack_message_event "$1" "$3" "$4" "${5:-}" | jq -c --arg root "$2" --arg parent "${6:-}" \
        '. + {thread_ts:$root} + (if $parent == "" then {} else {parent_user_id:$parent} end)'
}
slack_push_message() {
    require_ci_image slack_push_message
    local event
    event="$(slack_message_event "$2" "$3" "$4" "${5:-}" "${6-$(_scenario_channel_type "$2")}")" || fail 'cannot build message'
    slack_stub_push "$1" "${event}" "${7:-}"
}
slack_push_mention() {
    require_ci_image slack_push_mention
    local event
    event="$(slack_mention_event "$2" "$3" "$4" "${5:-}")" || fail 'cannot build mention'
    slack_stub_push "$1" "${event}" "${6:-}"
}
slack_push_broadcast() {
    require_ci_image slack_push_broadcast
    local text
    text="$(scenario_broadcast_text "$3" "$4")" || exit 1
    slack_push_message "$1" "$2" "${text}" "$5" '' "$(_scenario_channel_type "$2")" "${6:-}"
}
slack_push_reply() {
    require_ci_image slack_push_reply
    local event
    event="$(slack_reply_event "$2" "$3" "$4" "$5" "${6:-}" "${7:-}")" || fail 'cannot build reply'
    slack_stub_push "$1" "${event}" "${8:-}"
}
slack_push_own_reply() {
    require_ci_image slack_push_own_reply
    local user
    user="$(slack_stub_identity "$1" user_id)" || exit 1
    slack_push_reply "$1" "$2" "$3" "$4" "$5" '' "${user}" "${6:-}"
}
slack_push_other_bot() {
    require_ci_image slack_push_other_bot
    local event user bot
    user="$(scenario_id U other-bot)" || exit 1
    bot="$(scenario_id B other-bot)" || exit 1
    event="$(slack_message_event "$2" "$3" "$4" "${user}" | jq -c --arg bot "${bot}" '. + {subtype:"bot_message",bot_id:$bot}')" \
        || fail 'cannot build other bot message'
    slack_stub_push "$1" "${event}" "${5:-}"
}
slack_push_edit() {
    require_ci_image slack_push_edit
    local event
    event="$(slack_message_event "$2" "$4" "$3" | jq -c --arg at "$5" \
        '. as $m | {type:"message",subtype:"message_changed",channel:$m.channel,channel_type:$m.channel_type,event_ts:$at,ts:$at,message:($m | del(.channel,.channel_type) | .edited={user:.user,ts:$at})}')" \
        || fail 'cannot build edit'
    slack_stub_push "$1" "${event}" "${6:-}"
}
slack_push_delete() {
    require_ci_image slack_push_delete
    local event
    event="$(jq -cn --arg c "$2" --arg ts "$3" --arg at "$4" --arg ct "$(_scenario_channel_type "$2")" \
        '{type:"message",subtype:"message_deleted",channel:$c,channel_type:$ct,deleted_ts:$ts,event_ts:$at,ts:$at}')" || fail 'cannot build delete'
    slack_stub_push "$1" "${event}" "${5:-}"
}
slack_push_reaction() {
    require_ci_image slack_push_reaction
    local event user
    user="$(scenario_id U human)" || exit 1
    event="$(jq -cn --arg c "$2" --arg ts "$3" --arg reaction "$4" --arg at "$5" --arg user "${user}" \
        '{type:"reaction_added",user:$user,reaction:$reaction,item:{type:"message",channel:$c,ts:$ts},event_ts:$at}')" || fail 'cannot build reaction'
    slack_stub_push "$1" "${event}"
}
slack_push_dm() {
    require_ci_image slack_push_dm
    slack_push_message "$1" "$2" "$3" "$4" '' im
}
slack_push_group_dm() {
    require_ci_image slack_push_group_dm
    slack_push_message "$1" "$2" "$3" "$4" '' mpim
}
_scenario_push_membership() {
    require_ci_image _scenario_push_membership
    local event
    event="$(slack_membership_event "$@")" || fail 'cannot build membership event'
    slack_stub_push "$2" "${event}"
}
slack_membership_event() {
    require_ci_image slack_membership_event
    [[ "$1" == member_joined_channel || "$1" == channel_left ]] || fail 'unknown membership event'
    local event user="${5:-self}" kind=C
    case "${user}" in
        self) user="$(slack_stub_identity "$2" user_id)" || exit 1 ;;
        other) user="$(scenario_id U other-member)" || exit 1 ;;
    esac
    [[ "$3" != G* ]] || kind=G
    event="$(jq -cn --arg type "$1" --arg c "$3" --arg at "$4" --arg user "${user}" --arg kind "${kind}" \
        '{type:$type,channel:$c,channel_type:$kind,user:$user,event_ts:$at}')" || fail 'cannot build membership event'
    printf '%s\n' "${event}"
}
slack_push_member_joined() {
    require_ci_image slack_push_member_joined
    _scenario_push_membership member_joined_channel "$@"
}
slack_push_channel_left() {
    require_ci_image slack_push_channel_left
    _scenario_push_membership channel_left "$@"
}
# slack_push_membership_ids <member_joined_channel|channel_left> <label> <channel> <ts>
# Prints the envelope ID and the Slack event_id it carries, tab separated:
# a live membership effect is recorded under that event_id.
slack_push_membership_ids() {
    require_ci_image slack_push_membership_ids
    local event
    event="$(slack_membership_event "$@")" || fail 'cannot build membership event'
    slack_push_event_ids "$2" "${event}"
}
# slack_push_event_ids <label> <event-json>: push one prebuilt event; print as
# slack_push_membership_ids does.
slack_push_event_ids() {
    require_ci_image slack_push_event_ids
    local request answer
    _scenario_check_stub_url push
    request="$(jq -cn --arg l "$1" --argjson e "$2" '{label:$l,event:$e}')" || fail 'cannot build event push'
    answer="$(curl -fsS --max-time "${SCENARIO_SLACK_PUSH_S}" -H 'Content-Type: application/json' \
        --data-binary @- "${SCENARIO_SLACK_STUB_URL}/_push" 2>/dev/null <<< "${request}")" || fail 'Slack stub push refused or timed out'
    jq -er 'select(.ok == true and (.envelope_id|type)=="string" and (.event_id|type)=="string") | "\(.envelope_id)\t\(.event_id)"' \
        <<< "${answer}" || fail 'push returned no envelope or event ID'
}

# The fixture supplies Slack metadata and independently expected queue/tag
# metadata. It represents an attachment notification, not a binary download.
scenario_attachment() {
    require_ci_image scenario_attachment
    local id
    id="$(scenario_id F "$1")" || exit 1
    jq -cn --arg id "${id}" '{slack:{id:$id,name:"scenario-note.txt",mimetype:"text/plain",size:23},
        queue:{name:"scenario-note.txt",mimetype:"text/plain",size:23},
        attributes:{attachment_count:"1",attachments:"scenario-note.txt (text/plain, 23 bytes)"}}'
}
scenario_stub_name() {
    require_ci_image scenario_stub_name
    [[ "$1" == user || "$1" == channel ]] || fail 'expected user or channel name'
    if [[ "$1" == channel && "$2" == D* ]]; then printf 'dm\n'
    else printf 'stub-%s\n' "${2,,}"; fi
}
slack_attachment_event() {
    require_ci_image slack_attachment_event
    local event
    case "$1" in
        message) event="$(slack_message_event "$2" "$4" "$5" "$6")" ;;
        mention) event="$(slack_mention_event "$2" "$4" "$5" "$6")" ;;
        reply) event="$(slack_reply_event "$2" "$3" "$4" "$5" "$6")" ;;
        *) fail 'slack_attachment_event: expected message, mention or reply' ;;
    esac
    [[ -n "${event}" ]] || fail 'cannot build attachment event'
    jq -ce --argjson fixture "$7" '.files=[$fixture.slack] | if .files[0].id then . else error("missing attachment") end' <<< "${event}"
}
slack_push_attachment() {
    require_ci_image slack_push_attachment
    local label="$1" event; shift
    event="$(slack_attachment_event "$@")" || fail 'cannot build attachment push'
    slack_stub_push "${label}" "${event}"
}
slack_recorded_button() {
    require_ci_image slack_recorded_button
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedRecordedButton "${SCENARIO_SLACK_RECORD:?}" "$@"
}
slack_push_button() {
    require_ci_image slack_push_button
    local button body
    button="$(slack_recorded_button "$1" "$2" "$3" "$4")" || fail 'missing or ambiguous recorded button'
    body="$(jq -cn --arg l "$1" --arg c "$2" --arg ts "$3" --arg user "$5" --argjson action "${button}" \
        '{label:$l,interactive:{type:"block_actions",user:{id:$user},channel:{id:$c},message:{ts:$ts},actions:[$action]}}')" || exit 1
    _scenario_stub_special_push "${body}"
}
shared_stub_permission() {
    require_ci_image shared_stub_permission
    local stub
    stub="$(_scenario_stub_dir shared_stub_permission)" || exit 1
    bun "${SCENARIO_FIXTURES}/shared-stub-permission.ts" "${stub}" "$@"
}
# Release a whole current wake, observing each exact Message before the next
# append. receipt itself stays one Message per call for identity-bound users.
shared_stub_receipt_wake() {
    require_ci_image shared_stub_receipt_wake
    # Shared-mode callers retain the container HOME/store. The receipt
    # observer validates its scenario scratch paths on every release.
    local result
    while :; do
        result="$(shared_stub_permission receipt "$@")" || return 1
        if jq -e '.wake_ended == true' <<< "${result}" > /dev/null; then printf '%s\n' "${result}"; return 0; fi
        jq -e '.covered == true and .wake_ended == false' <<< "${result}" > /dev/null \
            || fail 'unobserved manual wake release'
    done
}
shared_stub_permission_setup() {
    require_ci_image shared_stub_permission_setup
    _scenario_scratch_file "${SCENARIO_ROOT}/stub-hooks-tmp-probe"
    [[ ! -L "${SCENARIO_ROOT}/stub-hooks-tmp" ]] || fail 'hook TMPDIR is a symlink'
    mkdir -p -- "${SCENARIO_ROOT}/stub-hooks-tmp"
    export TMPDIR="${SCENARIO_ROOT}/stub-hooks-tmp"
    shared_stub_permission setup "$1"
}
shared_stub_notice_setup() {
    require_ci_image shared_stub_notice_setup
    _scenario_scratch_file "${SCENARIO_ROOT}/stub-hooks-tmp-probe"
    [[ ! -L "${SCENARIO_ROOT}/stub-hooks-tmp" ]] || fail 'hook TMPDIR is a symlink'
    mkdir -p -- "${SCENARIO_ROOT}/stub-hooks-tmp"
    export TMPDIR="${SCENARIO_ROOT}/stub-hooks-tmp"
    shared_stub_permission notice-setup "$1"
}
shared_stub_notice() {
    require_ci_image shared_stub_notice
    local action="$1"; shift
    case "${action}" in end|ended|resume) ;; *) fail 'expected notice end, ended or resume' ;; esac
    require_scenario_state shared_stub_notice
    shared_stub_permission "notice-${action}" "$@"
}
slack_post_mark() {
    require_ci_image slack_post_mark
    _scenario_scratch_file "${SCENARIO_SLACK_RECORD:?}"
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedPostMark "${SCENARIO_SLACK_RECORD}"
}
slack_successful_post() {
    require_ci_image slack_successful_post
    _scenario_scratch_file "${SCENARIO_SLACK_RECORD:?}"
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedSuccessfulPost "${SCENARIO_SLACK_RECORD}" "$@"
}
_scenario_wait_post() {
    require_ci_image _scenario_wait_post
    local entry="$1"; shift
    case "${entry}" in sharedSuccessfulPost|sharedMessagesWaitingPost) ;; *) fail 'unsupported post observer' ;; esac
    _scenario_scratch_file "${SCENARIO_SLACK_RECORD:?}"
    local bound="${RECORD_WAIT_S:-${SCENARIO_SLACK_PUSH_S}}" deadline value rc
    _scenario_check_timeout "${bound}" 'successful post wait'
    deadline=$(( $(_scenario_now_ms) + bound * 1000 ))
    while :; do
        if value="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" "${entry}" "${SCENARIO_SLACK_RECORD}" "$@" 2>/dev/null)"; then
            printf '%s\n' "${value}"
            return 0
        else rc=$?; fi
        (( rc == 75 )) || fail 'successful post evidence invalid'
        (( $(_scenario_now_ms) < deadline )) || fail 'successful post not observed within bound'
        sleep "${SCENARIO_POLL_S}"
    done
}
slack_wait_successful_post() {
    require_ci_image slack_wait_successful_post
    _scenario_wait_post sharedSuccessfulPost "$@"
}
slack_wait_messages_waiting() {
    require_ci_image slack_wait_messages_waiting
    _scenario_wait_post sharedMessagesWaitingPost "$@"
}
slack_push_observed_post() {
    require_ci_image slack_push_observed_post
    _scenario_scratch_file "${SCENARIO_SLACK_RECORD:?}"
    local user bot event
    user="$(slack_stub_identity "$2" user_id)" || exit 1
    bot="$(slack_stub_identity "$2" bot_id)" || exit 1
    event="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedObservedPostEvent "${SCENARIO_SLACK_RECORD}" "$2" "$3" "$4" "${user}" "${bot}")" \
        || fail 'cannot build echo of observed successful post'
    slack_stub_push "$1" "${event}" "${5:-}"
}

# Read-only evidence adapters. Snapshot publication writes only a fenced
# scenario artifact; no reader loads or repairs a running production store.
shared_queue_snapshot() {
    require_ci_image shared_queue_snapshot
    local output="$1" key="$2"; shift 2
    _scenario_scratch_file "${output}"
    _scenario_scratch_file "${output}.tmp"
    [[ "$(realpath -m -- "${output}")" != "$(realpath -e -- "${SLACK_STATE_DIR}")"/* ]] \
        || fail 'queue snapshots must be outside the live state directory'
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedQueueSnapshot "${SLACK_STATE_DIR}/queue/${key}.jsonl" "$@" > "${output}.tmp" \
        || fail 'cannot capture queue evidence'
    mv -- "${output}.tmp" "${output}"
}
shared_queue_receipts() {
    require_ci_image shared_queue_receipts
    local key="$1" originals="$2"; shift 2
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedQueueReceipts "${key}" "${SLACK_STATE_DIR}/server.log" \
        "${SLACK_STATE_DIR}/queue/${key}.jsonl" "${originals}" "$@"
}
# Set the caller's variable to a retained queue-receipt stderr evidence file.
_scenario_queue_receipt_stderr_file() {
    local -n _scenario_stderr_file="$1"
    _scenario_stderr_file="$(mktemp "${SCENARIO_ROOT:?}/queue-receipt-XXXXXX.stderr")" \
        || fail 'shared_wait_queue_drained: could not create stderr evidence'
}
shared_wait_queue_drained() {
    require_ci_image shared_wait_queue_drained
    local key="$1" originals="$2"; shift 2
    local idle="${DELIVERY_IDLE_WAIT_S:?}" overall="${DELIVERY_MAX_WAIT_S:?}" started last now status progress most=0 failure=''
    local stderr_file
    _scenario_queue_receipt_stderr_file stderr_file
    _scenario_check_timeout "${idle}" shared_wait_queue_drained
    _scenario_check_timeout "${overall}" shared_wait_queue_drained
    started="$(_scenario_now_ms)"; last="${started}"
    while :; do
        if status="$(shared_queue_receipts "${key}" "${originals}" "$@" 2> "${stderr_file}")"; then
            cat "${stderr_file}" >&2
            failure=''
        else
            failure="$(tail -n 1 "${stderr_file}")"; failure="${failure:0:1024}"
            status=''
        fi
        now="$(_scenario_now_ms)"
        (( now - started < overall * 1000 )) || break
        if [[ -n "${status}" ]]; then
            if jq -e '.complete' <<< "${status}" > /dev/null; then return 0; fi
            progress="$(jq -er '.progress' <<< "${status}")" || progress=0
            if (( progress > most )); then most="${progress}"; last="${now}"; fi
        fi
        (( now - last < idle * 1000 )) || break
        sleep "${SCENARIO_POLL_S}"
    done
    [[ -z "${status}" ]] || printf 'recorded: queue receipt evidence %s\n' "${status}"
    # Stderr: some callers discard this helper's stdout evidence.
    [[ -z "${failure}" ]] || printf 'recorded: queue receipt failure %s\n' "${failure}" >&2
    fail "shared_wait_queue_drained: incomplete receipts for ${key} (progress=${most}, idle=${idle}s, overall=${overall}s)"
}
shared_thread_joins() {
    require_ci_image shared_thread_joins
    local key="$1"; shift
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedThreadJoins "${SLACK_STATE_DIR}/threads/${key}.jsonl" "$@"
}
_scenario_own_post_read() {
    require_ci_image _scenario_own_post_read
    local remaining_ms="$1" entry="$2" key="$3" seconds; shift 3
    case "${entry}" in sharedOwnPostRecords|sharedOwnPostState) ;; *) fail 'unsupported own-post observer' ;; esac
    [[ "${remaining_ms}" =~ ^[0-9]+$ && "${remaining_ms}" -gt 0 ]] || fail 'invalid own-post read bound'
    [[ "${key}" =~ ^[A-Za-z0-9_-]+$ ]] || fail 'invalid own-post persona key'
    require_scenario_state _scenario_own_post_read
    _scenario_scratch_file "${SLACK_STATE_DIR}/threads/${key}.jsonl"
    printf -v seconds '%d.%03d' "$(( remaining_ms / 1000 ))" "$(( remaining_ms % 1000 ))"
    timeout --signal=KILL "${seconds}s" bun "${SCENARIO_FIXTURES}/fmk-texts.ts" "${entry}" \
        "${SLACK_STATE_DIR}/threads/${key}.jsonl" "$@"
}
shared_own_post_records() {
    require_ci_image shared_own_post_records
    _scenario_check_timeout "${SCENARIO_SLACK_PUSH_S}" shared_own_post_records
    _scenario_own_post_read "$(( SCENARIO_SLACK_PUSH_S * 1000 ))" sharedOwnPostRecords "$@"
}
shared_own_post_state() {
    require_ci_image shared_own_post_state
    _scenario_check_timeout "${SCENARIO_SLACK_PUSH_S}" shared_own_post_state
    _scenario_own_post_read "$(( SCENARIO_SLACK_PUSH_S * 1000 ))" sharedOwnPostState "$@"
}
shared_wait_own_post_state() {
    require_ci_image shared_wait_own_post_state
    local bound="${RECORD_WAIT_S:-${SCENARIO_SLACK_PUSH_S}}" deadline remaining read_ms value rc
    _scenario_check_timeout "${bound}" shared_wait_own_post_state
    _scenario_check_timeout "${SCENARIO_SLACK_PUSH_S}" shared_wait_own_post_state
    [[ "${bound}" -gt 0 && "${SCENARIO_SLACK_PUSH_S}" -gt 0 ]] || fail 'own-post wait bounds must be positive'
    deadline=$(( $(_scenario_now_ms) + bound * 1000 ))
    while :; do
        remaining=$(( deadline - $(_scenario_now_ms) ))
        (( remaining > 0 )) || fail 'own-post state not observed within bound'
        read_ms=$(( SCENARIO_SLACK_PUSH_S * 1000 ))
        (( read_ms <= remaining )) || read_ms="${remaining}"
        if value="$(_scenario_own_post_read "${read_ms}" sharedOwnPostState "$@" 2>/dev/null)"; then
            (( $(_scenario_now_ms) < deadline )) || fail 'own-post state observed after bound'
            printf '%s\n' "${value}"
            return 0
        else rc=$?; fi
        (( rc == 75 )) || fail 'own-post evidence invalid or read timed out'
        (( $(_scenario_now_ms) < deadline )) || fail 'own-post state not observed within bound'
        sleep "${SCENARIO_POLL_S}"
    done
}
shared_queue_joins_saved() {
    require_ci_image shared_queue_joins_saved
    local key="$1"; shift
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedQueueJoinsSaved "${SLACK_STATE_DIR}/threads/${key}.jsonl" "$@"
}
shared_dedupe_preserved() {
    require_ci_image shared_dedupe_preserved
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedDedupePreserved "$2" "${SLACK_STATE_DIR}/queue/$1.jsonl"
}
shared_delivery_expectation() {
    require_ci_image shared_delivery_expectation
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedDeliveryExpectation "$@"
}
shared_assert_accounting() {
    require_ci_image shared_assert_accounting
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedAssertAccounting "$@"
}
shared_expected_parts() {
    require_ci_image shared_expected_parts
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedExpectedParts "$@"
}
shared_assert_content() {
    require_ci_image shared_assert_content
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedAssertContent "$@"
}
# One process bound for new read-only projections and the pure request builder.
_scenario_shared_read() {
    require_ci_image _scenario_shared_read
    local entry="$1"; shift
    case "${entry}" in sharedRecoveryRequest|sharedRecoveryPending|sharedRecoveryConsumed|sharedInjectedExpectedParts|sharedAssertInjectedContent|sharedCronIdentity) ;; *) fail 'unsupported shared reader' ;; esac
    _scenario_check_timeout "${SCENARIO_SLACK_PUSH_S}" _scenario_shared_read
    [[ "${SCENARIO_SLACK_PUSH_S}" -gt 0 ]] || fail 'shared read bound must be positive'
    timeout --signal=KILL "${SCENARIO_SLACK_PUSH_S}s" bun "${SCENARIO_FIXTURES}/fmk-texts.ts" "${entry}" "$@"
}
shared_injected_expected_parts() {
    require_ci_image shared_injected_expected_parts
    _scenario_shared_read sharedInjectedExpectedParts "$@"
}
shared_assert_injected_content() {
    require_ci_image shared_assert_injected_content
    (( $# == 8 )) || fail 'injected content needs key, log, snapshot, source, sender, timestamp, text and parts'
    _scenario_scratch_file "$2"
    _scenario_scratch_file "$3"
    _scenario_shared_read sharedAssertInjectedContent "$@"
}
shared_cron_identity() {
    require_ci_image shared_cron_identity
    (( $# == 2 )) || fail 'cron identity needs crontable file and prompt path as written'
    _scenario_scratch_file "$1"
    _scenario_shared_read sharedCronIdentity "$@"
}

# Publish only the normal operator request. No authority repair or server
# lifecycle happens here, and a cold refused start cannot be awaited here.
configuration_recovery_request() {
    require_ci_image configuration_recovery_request
    require_scenario_state configuration_recovery_request
    (( $# == 3 || $# == 4 )) || fail 'recovery request needs id, damaged evidence, new retained request file and optional replacement input'
    local id="$1" damaged="$2" retained="$3" replacement="${4:-}" request
    local config="${SLACK_STATE_DIR}/config.json"
    _scenario_scratch_file "${damaged}"
    _scenario_scratch_file "${retained}"
    [[ "$(realpath -m -- "${retained}")" != "$(realpath -e -- "${SLACK_STATE_DIR}")"/* ]] \
        || fail 'retained recovery request must be outside live state'
    [[ ! -e "${retained}" ]] || fail 'retained recovery request already exists'
    if [[ $# == 4 ]]; then
        _scenario_scratch_file "${replacement}"
        request="$(_scenario_shared_read sharedRecoveryRequest "${id}" "${damaged}" "${replacement}")" \
            || fail 'cannot build replacement recovery request'
    else
        request="$(_scenario_shared_read sharedRecoveryRequest "${id}" "${damaged}")" \
            || fail 'cannot build restoration recovery request'
    fi
    ( set -o noclobber; printf '%s' "${request}" > "${retained}" ) || fail 'cannot retain exact recovery request'
    cp -- "${retained}" "${config}.request.tmp" || fail 'cannot stage recovery request'
    mv -- "${config}.request.tmp" "${config}.request" || fail 'cannot publish recovery request'
}
shared_recovery_pending() {
    require_ci_image shared_recovery_pending
    require_scenario_state shared_recovery_pending
    (( $# == 2 )) || fail 'recovery preview needs retained request and preview files'
    _scenario_scratch_file "$1"
    _scenario_scratch_file "$2"
    _scenario_shared_read sharedRecoveryPending "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" "$@"
}
shared_recovery_consumed() {
    require_ci_image shared_recovery_consumed
    require_scenario_state shared_recovery_consumed
    (( $# == 2 )) || fail 'recovery consumption needs retained request and reviewed preview files'
    _scenario_scratch_file "$1"
    _scenario_scratch_file "$2"
    _scenario_shared_read sharedRecoveryConsumed "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" "$@"
}
shared_persona_facts() {
    require_ci_image shared_persona_facts
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedPersonaFacts "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" "$@"
}
shared_membership_event() {
    require_ci_image shared_membership_event
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" sharedMembershipEvent "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" "$@"
}

# Control snapshots contain fake token suffixes only. Never print a whole
# control or server rejection body. The stub's first file load precedes our
# POST, so its watched file cannot later overwrite this snapshot unchanged.
_scenario_scratch_file() {
    local path="$1" root real
    [[ -n "${SCENARIO_ROOT:-}" && "$1" == "${SCENARIO_ROOT}"/* && ! -L "$1" ]] || fail 'file is outside scenario scratch or is a symlink'
    root="$(realpath -e -- "${SCENARIO_ROOT}")" || fail 'cannot resolve scratch root'
    real="$(realpath -m -- "${path}")" || fail 'cannot resolve scratch file'
    [[ "${real}" == "${root}"/* && ( ! -e "${path}" || -f "${path}" ) ]] || fail 'scratch file is not regular or escapes scratch'
}
_scenario_stub_control_http() {
    require_ci_image _scenario_stub_control_http
    _scenario_check_stub_url controls
    local answer
    # Body on stdin: a control with full inventory pages exceeds one argv
    # string's kernel limit (MAX_ARG_STRLEN, 128 KiB) and curl would not start.
    answer="$(curl -fsS --max-time "${SCENARIO_SLACK_PUSH_S}" -H 'Content-Type: application/json' \
        --data-binary @- "${SCENARIO_SLACK_STUB_URL}/_control" 2>/dev/null <<< "$1")" || fail 'Slack stub rejected control or timed out'
    jq -e '.ok == true' <<< "${answer}" >/dev/null || fail 'Slack stub did not accept control'
}
slack_stub_control_seed() {
    require_ci_image slack_stub_control_seed
    local path="$1" team label suffix user bot app rules='[]' rule; shift
    _scenario_scratch_file "${path}"
    (( $# > 0 && $# % 2 == 0 )) || fail 'control seed needs label/fake-suffix pairs'
    team="$(scenario_id T team)" || exit 1
    while (( $# )); do
        label="$1"; suffix="$2"; shift 2
        [[ -n "${label}" && -n "${suffix}" ]] || fail 'empty stub label or suffix'
        user="$(scenario_id U "${label}-bot")" || exit 1
        bot="$(scenario_id B "${label}-bot")" || exit 1
        app="$(scenario_id A "${label}-app")" || exit 1
        rule="$(jq -cn --arg l "${label}" --arg s "${suffix}" --arg u "${user}" --arg b "${bot}" --arg a "${app}" --arg t "${team}" \
            '{label:$l,suffix:$s,user_id:$u,bot_id:$b,app_id:$a,team_id:$t,memberships:[],auth:"ok",connections:"ok"}')" || fail 'cannot build stub rule'
        rules="$(jq -cn --argjson rules "${rules}" --argjson rule "${rule}" '$rules+[$rule]')" || fail 'cannot collect stub rules'
    done
    jq -cn --argjson rules "${rules}" '{tokens:$rules}' | write_file "${path}"
}
slack_stub_controls() {
    require_ci_image slack_stub_controls
    _scenario_scratch_file "$1"
    local body
    body="$(jq -ce 'del(.socket_closes,.pushes)' "$1")" || fail 'cannot read initial Slack controls'
    SCENARIO_SLACK_CONTROL="${SCENARIO_ROOT}/shared-slack-control.json"
    [[ "$1" != "${SCENARIO_SLACK_CONTROL}" ]] || fail 'initial control must differ from private snapshot'
    _scenario_scratch_file "${SCENARIO_SLACK_CONTROL}"
    _scenario_stub_control_http "${body}"
    write_file "${SCENARIO_SLACK_CONTROL}" <<< "${body}"
}
_scenario_stub_control_patch() {
    require_ci_image _scenario_stub_control_patch
    local filter="$1" body; shift
    [[ -n "${SCENARIO_SLACK_CONTROL:-}" ]] || fail 'call slack_stub_controls first'
    _scenario_scratch_file "${SCENARIO_SLACK_CONTROL}"
    body="$(jq -ce "$@" "del(.socket_closes,.pushes) | ${filter}" "${SCENARIO_SLACK_CONTROL}")" || fail 'invalid Slack control arguments'
    _scenario_stub_control_http "${body}"
    write_file "${SCENARIO_SLACK_CONTROL}" <<< "${body}"
}
slack_stub_identity() {
    require_ci_image slack_stub_identity
    case "$2" in user_id|bot_id|team_id|app_id) ;; *) fail 'unknown Slack identity field' ;; esac
    [[ -n "${SCENARIO_SLACK_CONTROL:-}" ]] || fail 'call slack_stub_controls first'
    _scenario_scratch_file "${SCENARIO_SLACK_CONTROL}"
    jq -er --arg l "$1" --arg field "$2" \
        '[.tokens[] | select(.label==$l) | .[$field]] | unique | if length==1 and (.[0]|type)=="string" and (.[0]|length)>0 then .[0] else error("identity must be explicit and unambiguous") end' \
        "${SCENARIO_SLACK_CONTROL}" || fail 'control has no unambiguous explicit identity'
}
_scenario_stub_special_push() {
    require_ci_image _scenario_stub_special_push
    _scenario_check_stub_url push
    local answer
    answer="$(curl -fsS --max-time "${SCENARIO_SLACK_PUSH_S}" -H 'Content-Type: application/json' \
        --data-binary @- "${SCENARIO_SLACK_STUB_URL}/_push" 2>/dev/null <<< "$1")" || fail 'Slack stub push refused or timed out'
    jq -er 'select(.ok == true) | .envelope_id | select(type=="string" and length>0)' <<< "${answer}" || fail 'push returned no envelope ID'
}
slack_stub_redeliver() {
    require_ci_image slack_stub_redeliver
    local body
    body="$(jq -cn --arg l "$1" --arg id "$2" --arg n "${3:-}" --arg reason "${4:-timeout}" \
        '{label:$l,redeliver:({envelope_id:$id,retry_reason:$reason} + (if $n=="" then {} else {retry_attempt:($n|tonumber)} end))}')" || fail 'invalid redelivery'
    _scenario_stub_special_push "${body}"
}
slack_stub_push_installation() {
    require_ci_image slack_stub_push_installation
    local team app user body
    team="$(slack_stub_identity "$3" team_id)" || exit 1
    app="$(slack_stub_identity "$3" app_id)" || exit 1
    user="$(slack_stub_identity "$3" user_id)" || exit 1
    body="$(jq -cn --arg l "$1" --argjson e "$2" --arg team "${team}" --arg app "${app}" --arg user "${user}" \
        '{label:$l,event:$e,installation:{team_id:$team,api_app_id:$app,authorizations:[{team_id:$team,user_id:$user,is_bot:true,is_enterprise_install:false}]}}')" || fail 'invalid installation push'
    _scenario_stub_special_push "${body}"
}
slack_stub_close_socket() {
    require_ci_image slack_stub_close_socket
    _scenario_stub_control_patch '.socket_closes=[{label:$l,refuse_connections:$n}]' --arg l "$1" --argjson n "${2:-0}"
}
slack_stub_inventory_body() {
    require_ci_image slack_stub_inventory_body
    local next="$1"; shift
    # Slack's own type fields: CSCB takes a channel's type only from
    # is_channel/is_group beside is_im/is_mpim false, else eligibility is missing.
    jq -cn --arg next "${next}" --args '
      {ok:true,channels:[$ARGS.positional[] | split("/") as $p |
        {id:$p[0],is_channel:($p[1]!="private"),is_group:($p[1]=="private"),is_im:false,is_mpim:false,
         is_private:($p[1]=="private"),is_ext_shared:($p[2]=="external")} +
        (if $p[3]=="omit" then {} else {is_member:($p[3]!="nonmember")} end)],response_metadata:{next_cursor:$next}}' "$@"
}
slack_stub_inventory_page() {
    require_ci_image slack_stub_inventory_page
    local label="$1" cursor="$2" body; shift 2
    body="$(slack_stub_inventory_body "$@")" || fail 'invalid inventory page'
    # A large page (test-45's 1,100 channels) exceeds one argv string's kernel
    # limit, so jq reads it from a file descriptor, not --argjson.
    _scenario_stub_control_patch 'if any(.tokens[]; .label==$l) then (.tokens[] | select(.label==$l) | .inventory_pages[$c])=$page[0] else error("unknown label") end' \
        --arg l "${label}" --arg c "${cursor}" --slurpfile page <(printf '%s\n' "${body}")
}
slack_stub_inventory_pages() {
    require_ci_image slack_stub_inventory_pages
    local label="$1" cursor="$2" final="$3" limit="$4" key next part=1 pages='{}' body
    shift 4
    [[ "${limit}" =~ ^[1-9][0-9]*$ ]] || fail 'inventory page size must be a positive integer'
    key="${cursor}"
    while :; do
        next="${final}"
        (( $# <= limit )) || next="${cursor:-first}-page-$((part + 1))"
        body="$(slack_stub_inventory_body "${next}" "${@:1:limit}")" || fail 'invalid inventory page'
        pages="$(jq -c --arg k "${key}" --slurpfile page <(printf '%s\n' "${body}") '.[$k]=$page[0]' <<< "${pages}")" \
            || fail 'cannot collect inventory pages'
        (( $# > limit )) || break
        shift "${limit}"
        part=$((part + 1))
        key="${next}"
    done
    # One control replacement installs the whole chain.
    _scenario_stub_control_patch 'if any(.tokens[]; .label==$l) then (.tokens[] | select(.label==$l) | .inventory_pages) += $pages[0] else error("unknown label") end' \
        --arg l "${label}" --slurpfile pages <(printf '%s\n' "${pages}")
}
slack_stub_inventory_clear() {
    require_ci_image slack_stub_inventory_clear
    _scenario_stub_control_patch 'if any(.tokens[]; .label==$l) then (.tokens[] | select(.label==$l) | .inventory_pages)={} else error("unknown label") end' --arg l "$1"
}
# slack_stub_inventory_stage <label> <page-size|memberships> <channel>...
# Replaces only the label's inventory, as raw pages from the first cursor or
# as memberships, without a control replacement: every fault counter and
# refusal count stays armed. Prints the stub's inventory record seq. The
# private snapshot takes the same value, so a later replacement keeps it.
slack_stub_inventory_stage() {
    require_ci_image slack_stub_inventory_stage
    local label="$1" limit="$2" field=inventory_pages value='{}' key='' next part=1 page request answer body
    shift 2
    [[ -n "${SCENARIO_SLACK_CONTROL:-}" ]] || fail 'call slack_stub_controls first'
    _scenario_scratch_file "${SCENARIO_SLACK_CONTROL}"
    _scenario_check_stub_url inventory
    if [[ "${limit}" == memberships ]]; then
        field=memberships
        value="$(jq -cn '$ARGS.positional' --args "$@")" || fail 'invalid memberships'
    else
        [[ "${limit}" =~ ^[1-9][0-9]*$ ]] || fail 'inventory page size must be a positive integer'
        while :; do
            next=''
            (( $# <= limit )) || next="first-page-$((part + 1))"
            page="$(slack_stub_inventory_body "${next}" "${@:1:limit}")" || fail 'invalid inventory page'
            value="$(jq -c --arg k "${key}" --slurpfile page <(printf '%s\n' "${page}") '.[$k]=$page[0]' <<< "${value}")" \
                || fail 'cannot collect inventory pages'
            (( $# > limit )) || break
            shift "${limit}"
            part=$((part + 1))
            key="${next}"
        done
    fi
    request="$(jq -cn --arg l "${label}" --arg f "${field}" --slurpfile v <(printf '%s\n' "${value}") '{label:$l,($f):$v[0]}')" \
        || fail 'cannot build inventory stage'
    answer="$(curl -fsS --max-time "${SCENARIO_SLACK_PUSH_S}" -H 'Content-Type: application/json' \
        --data-binary @- "${SCENARIO_SLACK_STUB_URL}/_inventory" 2>/dev/null <<< "${request}")" || fail 'Slack stub refused inventory stage'
    body="$(jq -ce --arg l "${label}" --arg f "${field}" --slurpfile v <(printf '%s\n' "${value}") \
        'if any(.tokens[]; .label==$l) then (.tokens[] | select(.label==$l) | .[$f])=$v[0] else error("unknown label") end' \
        "${SCENARIO_SLACK_CONTROL}")" || fail 'cannot update Slack control snapshot'
    write_file "${SCENARIO_SLACK_CONTROL}" <<< "${body}"
    jq -er 'select(.ok == true) | .seq | select(type=="number")' <<< "${answer}" || fail 'inventory stage returned no record seq'
}
slack_stub_fault() {
    require_ci_image slack_stub_fault
    local label="$1" method="$2" outcome="$3" fault; shift 3
    fault="$(jq -cen --arg method "${method}" --arg outcome "${outcome}" --args '
      reduce $ARGS.positional[] as $arg ({method:$method,outcome:$outcome};
        ($arg|index("=")) as $i | if $i==null then error("expected key=value") else
        ($arg[0:$i]) as $k | ($arg[$i+1:]) as $v |
        if (["cursor","channel","user","thread_ts","error"]|index($k))!=null then .[$k]=$v
        elif (["after","times","retry_after","delay_ms"]|index($k))!=null then .[$k]=($v|tonumber)
        elif $k=="performed" or $k=="body" then .[$k]=($v|fromjson)
        else error("unknown fault field") end end)' "$@")" || fail 'invalid fault fields'
    _scenario_stub_control_patch 'if any(.tokens[]; .label==$l) then (.tokens[] | select(.label==$l) | .faults) += [$fault] else error("unknown label") end' \
        --arg l "${label}" --argjson fault "${fault}"
}
slack_stub_inventory_fault() {
    require_ci_image slack_stub_inventory_fault
    local l="$1" c="$2" o="$3"
    shift 3
    slack_stub_fault "${l}" users.conversations "${o}" "cursor=${c}" "$@"
}
slack_stub_post_lost() {
    require_ci_image slack_stub_post_lost
    local l="$1" c="$2" p="$3"
    shift 3
    slack_stub_fault "${l}" chat.postMessage lost "channel=${c}" "performed=${p}" "$@"
}
slack_stub_post_fail() {
    require_ci_image slack_stub_post_fail
    local l="$1" c="$2" o="$3"
    shift 3
    [[ "${o}" == error || "${o}" == rate_limit ]] || fail 'expected error or rate_limit'
    slack_stub_fault "${l}" chat.postMessage "${o}" "channel=${c}" "$@"
}
slack_stub_history_fault() {
    require_ci_image slack_stub_history_fault
    local l="$1" m="$2" o="$3"
    shift 3
    [[ "${m}" == history || "${m}" == replies ]] || fail 'expected history or replies'
    slack_stub_fault "${l}" "conversations.${m}" "${o}" "$@"
}
slack_stub_faults_clear() {
    require_ci_image slack_stub_faults_clear
    _scenario_stub_control_patch 'if any(.tokens[]; .label==$l) then (.tokens[] | select(.label==$l) | .faults)=[] else error("unknown label") end' --arg l "$1"
}
slack_stub_history() {
    require_ci_image slack_stub_history
    _scenario_stub_control_patch '.history.page_size=$n' --argjson n "$1"
}
slack_stub_history_seed() {
    require_ci_image slack_stub_history_seed
    _scenario_stub_control_patch '.history.messages += [{channel:$c,message:$message}]' --arg c "$1" --argjson message "$2"
}

# JSONL readers ignore only a partial last line. Missing evidence for an ACK
# assertion is a failure, never a successful zero observation.
_scenario_complete_jsonl() {
    require_ci_image _scenario_complete_jsonl
    _scenario_scratch_file "$1"
    [[ -e "$1" ]] || return 0
    python3 - "$1" <<'PY'
import json, sys
with open(sys.argv[1]) as stream:
    for line in stream:
        if not line.endswith("\n"):
            break
        try:
            value = json.loads(line)
            if not isinstance(value, dict):
                raise ValueError()
        except ValueError:
            sys.exit("malformed complete evidence record")
        print(line, end="")
PY
}
slack_stub_records() {
    require_ci_image slack_stub_records
    local event="$1"; shift
    [[ -n "${SCENARIO_SLACK_RECORD:-}" ]] || fail 'SCENARIO_SLACK_RECORD is unset'
    _scenario_complete_jsonl "${SCENARIO_SLACK_RECORD}" | jq -c --arg event "${event}" --args '
      select(.event==$event) | . as $row | select(all($ARGS.positional[];
        index("=") as $i | if $i==null then error("expected field=value") else
        .[0:$i] as $k | .[$i+1:] as $v | ($row[$k]!=null and ($row[$k]|tostring)==$v) end))' "$@"
}
slack_stub_record_count() {
    require_ci_image slack_stub_record_count
    slack_stub_records "$@" | jq -s 'length'
}
slack_stub_record_field() {
    require_ci_image slack_stub_record_field
    local field="$1"
    shift
    slack_stub_records "$@" | jq -sr --arg field "${field}" 'last | .[$field] // empty'
}
slack_stub_control_fired() {
    require_ci_image slack_stub_control_fired
    case "$1" in fault|fault-settled|redelivery|push-installation|socket-close|socket-close-missed|connection-refused) ;; *) fail 'not a control evidence event' ;; esac
    local lines
    lines="$(slack_stub_records "$@")" || fail 'cannot read control evidence'
    [[ -n "${lines}" ]] || fail 'the requested control has no fired record'
    printf '%s\n' "${lines}"
}
slack_ack_count() {
    require_ci_image slack_ack_count
    [[ "$(slack_stub_record_count push "envelope_id=$1")" == 1 ]] || fail 'ACK query needs exactly one recorded push'
    slack_stub_record_count ws-message "envelope_id=$1"
}
_scenario_ack_bound() {
    [[ "$1" =~ ^[0-9]+([.][0-9]+)?$ ]] || fail 'ACK bound must be nonnegative seconds'
    python3 - "$1" <<'PY'
import math,sys
value = float(sys.argv[1]) * 1000
if not math.isfinite(value): sys.exit("invalid ACK bound")
print(math.ceil(value))
PY
}
slack_wait_one_ack() {
    require_ci_image slack_wait_one_ack
    local bound deadline count
    bound="$(_scenario_ack_bound "${2:-${RECORD_WAIT_S:-${SCENARIO_SLACK_PUSH_S}}}")" || exit 1
    deadline=$(( $(_scenario_now_ms) + bound ))
    while :; do
        count="$(slack_ack_count "$1")" || exit 1
        (( count <= 1 )) || fail 'more than one ACK for the envelope'
        (( count != 1 )) || return 0
        (( $(_scenario_now_ms) < deadline )) || fail 'no ACK within bound'
        sleep "${SCENARIO_POLL_S}"
    done
}
slack_expect_no_ack() {
    require_ci_image slack_expect_no_ack
    local bound deadline count
    bound="$(_scenario_ack_bound "$2")" || exit 1
    deadline=$(( $(_scenario_now_ms) + bound ))
    while :; do
        count="$(slack_ack_count "$1")" || exit 1
        (( count == 0 )) || fail 'unexpected ACK for envelope'
        (( $(_scenario_now_ms) < deadline )) || return 0
        sleep "${SCENARIO_POLL_S}"
    done
}
slack_envelope_times() {
    require_ci_image slack_envelope_times
    [[ "$(slack_stub_record_count push "envelope_id=$1")" == 1 ]] || fail 'timing query needs exactly one push'
    _scenario_complete_jsonl "${SCENARIO_SLACK_RECORD}" | jq -cs --arg id "$1" '
      [ .[] | select(.envelope_id==$id)] as $rows |
      {envelope_id:$id,push:([$rows[]|select(.event=="push")|{sent_mono_ms,connection_id}]|first),
       acks:[$rows[]|select(.event=="ws-message")|{ack_mono_ms,connection_id}]} |
      if (.push.sent_mono_ms|type)!="number" or any(.acks[]; (.ack_mono_ms|type)!="number") then error("missing monotonic evidence") else . end'
}

scenario_attempt_id() {
    require_ci_image scenario_attempt_id
    [[ -n "${1:-}" ]] || fail 'attempt name is required'
    printf '%s:%s\n' "${TEST_NAME}" "$1"
}
attempt_args() {
    require_ci_image attempt_args
    jq -cn --arg id "$1" --arg c "$2" --arg d "$3" --arg intent "${4:-assignment}" \
        '{channel:$c,delivery:$d,attempt_id:$id,intent:$intent}'
}
_scenario_session_file() {
    require_ci_image _scenario_session_file
    local stub key path
    stub="$(_scenario_stub_dir session-record)" || exit 1
    key="$(_scenario_stub_key session-record "$1")" || exit 1
    case "$2" in requests|results|sessions) ;; *) fail 'unknown session record kind' ;; esac
    path="${stub}/stub-mcp-$2.${key}${SCENARIO_STUB_RECORD_SUFFIX}"
    _scenario_scratch_file "${path}"
    printf '%s\n' "${path}"
}
_scenario_session_submit() {
    require_ci_image _scenario_session_submit
    local dir="$1" grouped="$2" file id lines count; shift 2
    (( $# > 0 && $# % 3 == 0 )) || fail 'session submission needs tool/args/keep-or-lose triples'
    file="$(_scenario_session_file "${dir}" requests)" || exit 1
    id="${SCENARIO_TAG}-${BASHPID}-${EPOCHREALTIME//[.,]/}-${RANDOM}"
    lines="$(jq -crn --arg id "${id}" --argjson grouped "${grouped}" --args '
      $ARGS.positional as $a | range(0; $a|length; 3) as $i |
      ($a[$i+1]|fromjson) as $args |
      if ($args|type)!="object" or ($a[$i]|test("^[A-Za-z0-9_.-]{1,128}$")|not) or
         ($a[$i+2]!="keep" and $a[$i+2]!="lose") then error("invalid call") else
      {id:($id+"-"+($i/3|tostring)),method:"tools/call",tool:$a[$i],arguments:$args} +
      (if $grouped then {group:$id} else {} end) +
      (if $a[$i+2]=="lose" then {lose_response:true} else {} end) end' "$@" | jq -ca '.')" || fail 'invalid session call group'
    # ASCII JSON and the whole group plus final newline fit one printf write.
    (( ${#lines} < SCENARIO_STUB_REQUEST_MAX_BYTES )) || fail 'session group exceeds single-write bound'
    if [[ -f "${file}" ]]; then
        count="$(jq -sr --arg id "${id}" '[.[]|select(.id|startswith($id+"-"))]|length' "${file}")" || fail 'cannot read prior requests'
        (( count == 0 )) || fail 'duplicate request identifier'
    fi
    printf '%s\n' "${lines}" >> "${file}" || fail 'cannot append session group'
    jq -r '.id' <<< "${lines}"
}
stub_session_submit() {
    require_ci_image stub_session_submit
    _scenario_session_submit "$1" false "$2" "$3" "${4:-keep}"
}
stub_session_group() {
    require_ci_image stub_session_group
    local dir="$1"; shift
    _scenario_session_submit "${dir}" true "$@"
}
stub_session_result() {
    require_ci_image stub_session_result
    local file bound deadline found
    file="$(_scenario_session_file "$1" results)" || exit 1
    bound="$(_scenario_ack_bound "${3:-${SCENARIO_STUB_CALL_S}}")" || exit 1
    deadline=$(( $(_scenario_now_ms) + bound ))
    while :; do
        found="$(_scenario_complete_jsonl "${file}" | jq -cs --arg id "$2" \
            '[.[]|select(.id==$id)] | if length>1 then error("duplicate results") elif length==1 then .[0] else empty end')" || fail 'cannot read call result'
        if [[ -n "${found}" ]]; then printf '%s\n' "${found}"; return 0; fi
        (( $(_scenario_now_ms) < deadline )) || fail 'no session result within bound'
        sleep "${SCENARIO_POLL_S}"
    done
}
stub_session_call_lost() {
    require_ci_image stub_session_call_lost
    local id line
    id="$(stub_session_submit "$1" "$2" "$3" lose)" || exit 1
    line="$(stub_session_result "$1" "${id}")" || exit 1
    jq -e '.status=="lost" and .text=="" and .isError==true and (.session_id|type)=="string"' <<< "${line}" >/dev/null \
        || fail 'the response was not demonstrably lost after HTTP headers'
    printf '%s\n' "${line}"
}
stub_session_sessions() {
    require_ci_image stub_session_sessions
    local file
    file="$(_scenario_session_file "$1" sessions)" || exit 1
    _scenario_complete_jsonl "${file}"
}
scenario_attempt_call() {
    require_ci_image scenario_attempt_call
    local tool
    tool="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" SET_CHANNEL_DELIVERY_TOOL)" || fail 'cannot print tool name'
    case "${3:-keep}" in
        keep) stub_session_call "$1" "${tool}" "$2" ;;
        lose) stub_session_call_lost "$1" "${tool}" "$2" ;;
        *) fail 'attempt call expects keep or lose' ;;
    esac
}
scenario_attempt_group() {
    require_ci_image scenario_attempt_group
    local dir="$1" tool args calls=(); shift
    tool="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" SET_CHANNEL_DELIVERY_TOOL)" || fail 'cannot print tool name'
    for args in "$@"; do calls+=("${tool}" "${args}" keep); done
    stub_session_group "${dir}" "${calls[@]}"
}
expect_attempt() {
    require_ci_image expect_attempt
    require_scenario_state expect_attempt
    local step="$1" dir="$2" args="$3" key="$4" effective="$5" history="${6:-new}" want_error="${7:-false}" line expected
    line="$(scenario_attempt_call "${dir}" "${args}")" || exit 1
    jq -e 'has("error")|not' <<< "${line}" >/dev/null || fail "${step}: no tool result"
    expected="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" channelDeliveryAttemptResultText \
        "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" "${key}" \
        "$(jq -r .channel <<< "${args}")" "$(jq -r .delivery <<< "${args}")" "$(jq -r .attempt_id <<< "${args}")" "${history}" "${effective}")" \
        || fail "${step}: cannot read durable attempt result"
    [[ "$(jq -r .isError <<< "${line}")" == "${want_error}" && "$(jq -r .text <<< "${line}")" == "${expected}" ]] \
        || fail "${step}: tool result differs from retained outcome/current facts"
}
_scenario_shared_value() {
    require_ci_image _scenario_shared_value
    require_scenario_state shared-value
    local entry="$1"; shift
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" "${entry}" \
        "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" "$@"
}
shared_channel_saved() {
    require_ci_image shared_channel_saved
    _scenario_shared_value sharedChannelSaved "$@"
}
shared_channel_effective() {
    require_ci_image shared_channel_effective
    _scenario_shared_value sharedChannelEffective "$@"
}
shared_thread_since() {
    require_ci_image shared_thread_since
    _scenario_shared_value sharedThreadSince "$@"
}
shared_thread_created() {
    require_ci_image shared_thread_created
    _scenario_shared_value sharedThreadCreated "$@"
}
shared_thread_file() {
    require_ci_image shared_thread_file
    require_scenario_state shared_thread_file
    [[ "$1" =~ ^[a-z0-9_]+$ ]] || fail 'invalid persona key'
    local file="${SLACK_STATE_DIR}/threads/$1.jsonl"
    _scenario_scratch_file "${file}"
    if [[ -f "${file}" ]]; then printf 'true\n'; else printf 'false\n'; fi
}
shared_attempt_order() {
    require_ci_image shared_attempt_order
    _scenario_shared_value sharedAttemptOrder "$@"
}
shared_attempt_applications() {
    require_ci_image shared_attempt_applications
    shared_attempt_order "$@" | jq -s 'length'
}
shared_queue_items() {
    require_ci_image shared_queue_items
    require_scenario_state shared_queue_items
    [[ "$1" =~ ^[a-z0-9_]+$ ]] || fail 'invalid persona key'
    local file="${SLACK_STATE_DIR}/queue/$1.jsonl"
    _scenario_scratch_file "${file}"
    bun "${SCENARIO_FIXTURES}/fmk-texts.ts" acceptedQueueItems "${file}"
}
shared_queued_count() {
    require_ci_image shared_queued_count
    shared_queue_items "$1" | jq -s --arg c "$2" --arg ts "$3" --arg via "${4:-}" \
        '[.[]|select(.channel==$c and .ts==$ts and ($via=="" or .via==$via))]|length'
}


# Covered reconnect proof snapshots use authoritative rows and real stub argv.
# Harness reads are outside the production call projection used by the proof.
covered_lifecycle_process_matches() {
    require_ci_image covered_lifecycle_process_matches
    require_scenario_home covered_lifecycle_process_matches
    [[ "$1" =~ ^[1-9][0-9]*$ && "$2" =~ ^[0-9]+$ && -O "/proc/$1" ]] || return 1
    [[ "$(_scenario_proc_starttime "$1")" == "$2" ]]
}
covered_lifecycle_row_snapshot() {
    require_ci_image covered_lifecycle_row_snapshot
    require_scenario_home covered_lifecycle_row_snapshot
    _scenario_tmux_check covered_lifecycle_row_snapshot
    local id="$1" output="$2" recorded pid start pane token name sid panes store owner count=0 got_name got_pane got_pid attempt liveness
    _scenario_check_instance_id covered_lifecycle_row_snapshot "${id}"
    # Wait only for AD's own process verdict; unknown is never treated as alive.
    # Forty reads with 250 ms spacing bound contention without changing any
    # production deadline or adopting an unverified process identity.
    for (( attempt=1; attempt<=40; attempt++ )); do
        COVERED_LIFECYCLE_FAILURE="${id}: authoritative get failed"
        ad_capture_retry get --instance-id "${id}"
        (( AD_RC == 0 )) || return 1
        COVERED_LIFECYCLE_FAILURE="${id}: malformed or foreign authoritative row"
        liveness="$(jq -er --arg id "${id}" 'select(.instance_id==$id) | .process_liveness |
          select(.=="alive" or .=="unknown" or .=="dead")' "${AD_OUT}")" || return 1
        [[ "${liveness}" != alive ]] || break
        COVERED_LIFECYCLE_FAILURE="${id}: AD process_liveness=${liveness}; alive required (attempt ${attempt}/40)"
        [[ "${liveness}" == unknown ]] && (( attempt < 40 )) || return 1
        sleep 0.25
    done
    COVERED_LIFECYCLE_FAILURE="${id}: recorded identity or process/pane ownership mismatch"
    recorded="$(_scenario_store_read covered_lifecycle_row_snapshot \
        "SELECT instance_id, session_id, tmux_session_name, launch_token, pid, proc_starttime, pane_id, pane_pid, pane_starttime FROM spawns WHERE instance_id = '${id}'" json)" || return 1
    recorded="$(jq -ce --slurpfile row "${AD_OUT}" 'select(length==1)|.[0]|
        select(.instance_id==$row[0].instance_id and .session_id==$row[0].session_id and .tmux_session_name==$row[0].tmux_session_name and
          $row[0].process_liveness=="alive" and (.pid|type)=="number" and .pid>0 and .pid==.pane_pid and
          (.proc_starttime|tostring|test("^[0-9]+$")) and (.proc_starttime|tostring)==(.pane_starttime|tostring) and
          (.pane_id|test("^%[0-9]+$")) and (.launch_token|test("^[0-9a-f]{16}$")))' <<< "${recorded}")" || return 1
    pid="$(jq -r .pid <<< "${recorded}")"; start="$(jq -r .proc_starttime <<< "${recorded}")"
    pane="$(jq -r .pane_id <<< "${recorded}")"; token="$(jq -r .launch_token <<< "${recorded}")"
    name="$(jq -r .tmux_session_name <<< "${recorded}")"
    covered_lifecycle_process_matches "${pid}" "${start}" || return 1
    panes="$(_scenario_tmux list-panes -a -F '#{session_id} #{session_name} #{pane_id} #{pane_pid}')" || return 1
    store="$(ad_store_id)" || return 1
    while read -r sid got_name got_pane got_pid; do
        [[ "${got_name}" == "${name}" && "${got_pane}" == "${pane}" && "${got_pid}" == "${pid}" ]] || continue
        owner="$(_scenario_tmux show-options -qv -t "${sid}" @ad_owner)" || return 1
        [[ "${owner}" == "ad1 ${token} ${sid} ${id} ${store}" ]] || return 1
        owner="$(_scenario_tmux show-options -p -qv -t "${pane}" @ad_pane)" || return 1
        [[ "${owner}" == "${token} ${pane}" ]] || return 1
        count=$(( count + 1 ))
    done <<< "${panes}"
    (( count == 1 )) && covered_lifecycle_process_matches "${pid}" "${start}" || return 1
    jq -e --argjson process "${recorded}" '. + {fixture_process_identity:$process}' "${AD_OUT}" > "${output}"
}

covered_lifecycle_snapshot() {
    require_ci_image covered_lifecycle_snapshot
    require_scenario_home covered_lifecycle_snapshot
    local id="$1" output="$2" server="$3" count file="${SCENARIO_BIN}/stub-claude-launches.jsonl"
    covered_lifecycle_row_snapshot "${id}" "${output}.row" || return 1
    COVERED_LIFECYCLE_FAILURE="${id}: worker launch count unavailable"
    count="$(flock -s "${file}" jq -s --arg id "${id}" '[.[]|select(.instance_id==$id)]|length' "${file}")" || return 1
    # shellcheck disable=SC2034 # read by the covered-regressions.sh caller on failure
    COVERED_LIFECYCLE_FAILURE="${id}: snapshot requires own waiting/covered row and writable output"
    jq -e --arg id "${id}" --arg server "${server}" --argjson count "${count}" '
      select(.instance_id==$id and .state=="waiting" and .busy_send=="covered") |
      . + {fixture_observed_at_ms:(now*1000),fixture_worker_launch_count:$count,fixture_server_pid:$server}' \
        "${output}.row" > "${output}"
}
covered_lifecycle_assert() {
    require_ci_image covered_lifecycle_assert
    require_scenario_home covered_lifecycle_assert
    bun "${SCENARIO_FIXTURES}/real-case-assertions.ts" covered-lifecycle "${SLACK_STATE_DIR}" "$1" \
        "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" "$2" "$3" "${SCENARIO_BIN}/stub-claude-launches.jsonl"
}
