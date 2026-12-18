#!/usr/bin/env bash
# Test 4: real AD fresh/resumed launches and an unanswered startup hold.
# The stub reports immediately for positive phases; CSCB never interprets its UI.
if [[ ! -e /etc/cscb-ci-image ]]; then
    echo "FAIL: test-4-resume-dialog: refused: /etc/cscb-ci-image is absent; this test runs only in a cscb-ci image (/ci)" >&2
    exit 1
fi

set -euo pipefail

TEST_NAME="test-4-resume-dialog"
PKG_DIR="/test-repo/node_modules/claude-slack-channel-bots"
FIXTURES="/tests/integration/fixtures"
DRIVER_LOG="/tmp/test-4-driver.log"
DRIVER_PERSONA="resume_test"
DRIVER_PERSONA_CHANNEL="C0RESUME1"
DRIVER_WORKING_DIRECTORY="/tmp/test-repo-resume"

fail() {
    echo "FAIL: ${TEST_NAME}: $1" >&2
    exit 1
}

# --- Prerequisites --------------------------------------------------------
command -v tmux >/dev/null 2>&1 \
    || fail "tmux not on PATH (image must include tmux — see docker/Dockerfile.test.base)"

command -v agent-director >/dev/null 2>&1 \
    || fail "agent-director not on PATH (Test 1 prerequisite / base image)"

test -d "${PKG_DIR}" \
    || fail "installed package not found at ${PKG_DIR} (Test 1 prerequisite)"

test -f "${FIXTURES}/stub-claude.sh" \
    || fail "stub-claude fixture missing at ${FIXTURES}/stub-claude.sh"

test -f "${FIXTURES}/driver.ts" \
    || fail "driver fixture missing at ${FIXTURES}/driver.ts"

test -f "${FIXTURES}/fmk-texts.ts" \
    || fail "value printer missing at ${FIXTURES}/fmk-texts.ts"

# --- The driver's state directory and its prompt files, from the package ----
# The driver resolves its state directory from SLACK_STATE_DIR; the key, the
# Persona Prompt File, the Shared Prompt File and the Tag Description are the
# installed package's own (fixtures/fmk-texts.ts).
STUB_BIN_DIR="/tmp/test-4-bin"
mkdir -p "${STUB_BIN_DIR}"
DRIVER_STATE_DIR="$(mktemp -d "${STUB_BIN_DIR}/state.XXXXXX")"
printed() {
    CSCB_PKG_DIR="${PKG_DIR}" bun "${FIXTURES}/fmk-texts.ts" "$@" || fail "fmk-texts could not print $1"
}
DRIVER_KEY="$(printed personaKey "${DRIVER_PERSONA}")"
PROMPT_FILE="$(printed personaPromptFilePath "${DRIVER_STATE_DIR}" "${DRIVER_KEY}")"
# The stub records each argument shell-quoted (printf %q).
printf -v PROMPT_FILE_Q '%q' "${PROMPT_FILE}"
SHARED_PROMPT_FILE="$(printed botSystemPromptPath "${DRIVER_STATE_DIR}")"
TAG_DESCRIPTION="$(printed TAG_DESCRIPTION)"
[[ -n "${TAG_DESCRIPTION}" && "${PROMPT_FILE}" == "${DRIVER_STATE_DIR}/bot-system-prompt.${DRIVER_KEY}.md" && "${PROMPT_FILE}" != "${SHARED_PROMPT_FILE}" ]] \
    || fail "values: the Persona Prompt File '${PROMPT_FILE}' is not a file of its own in ${DRIVER_STATE_DIR} beside the Shared Prompt File '${SHARED_PROMPT_FILE}', or the Tag Description is empty"

# --- Stub `claude` on PATH (ahead of any real claude) ---------------------
cp "${FIXTURES}/stub-claude.sh" "${STUB_BIN_DIR}/claude"
chmod +x "${STUB_BIN_DIR}/claude"
export PATH="${STUB_BIN_DIR}:${PATH}"

# Start with empty launch records.
LAUNCH_ARGS_FILE="${STUB_BIN_DIR}/stub-claude-launch-args"
LAUNCHES="${STUB_BIN_DIR}/stub-claude-launches.jsonl"
rm -f "${LAUNCH_ARGS_FILE}" "${LAUNCHES}"

command -v claude >/dev/null 2>&1 \
    || fail "stub claude not resolvable on PATH after install"
[ "$(command -v claude)" = "${STUB_BIN_DIR}/claude" ] \
    || fail "PATH resolves claude to $(command -v claude), expected ${STUB_BIN_DIR}/claude"

# --- Persona working directory ---------------------------------------------
mkdir -p "${DRIVER_WORKING_DIRECTORY}"
printf 'slow-exit\t%s\n' "$(realpath -e -- "${DRIVER_WORKING_DIRECTORY}")" > "${STUB_BIN_DIR}/stub-claude-modes"
git -C "${DRIVER_WORKING_DIRECTORY}" init -q 2>/dev/null || true

# --- Run the driver (NON-dry-run: SLACK_DRY_RUN deliberately unset) --------
# Write driver errors to a private log
# shown on failure; keep stdout (DRIVER: markers) for the phase asserts.
set +e
CSCB_PKG_DIR="${PKG_DIR}" \
SLACK_STATE_DIR="${DRIVER_STATE_DIR}" \
DRIVER_STUB_MODES_FILE="${STUB_BIN_DIR}/stub-claude-modes" \
DRIVER_PERSONA="${DRIVER_PERSONA}" \
DRIVER_PERSONA_CHANNEL="${DRIVER_PERSONA_CHANNEL}" \
DRIVER_WORKING_DIRECTORY="${DRIVER_WORKING_DIRECTORY}" \
    bun "${FIXTURES}/driver.ts" > /tmp/test-4-driver.out 2> "${DRIVER_LOG}"
DRIVER_RC=$?
set -e

DRIVER_OUT="$(cat /tmp/test-4-driver.out 2>/dev/null || true)"

# Surface driver output for debugging on failure.
if [ "${DRIVER_RC}" -ne 0 ]; then
    echo "--- driver stdout ---" >&2
    printf '%s\n' "${DRIVER_OUT}" >&2
    echo "--- driver stderr (tail) ---" >&2
    tail -n 40 "${DRIVER_LOG}" >&2 || true
    first_driver_fail="$(printf '%s\n' "${DRIVER_OUT}" | grep -m1 '^DRIVER_FAIL:' || true)"
    if [ -n "${first_driver_fail}" ]; then
        fail "driver reported ${first_driver_fail}"
    fi
    fail "driver exited ${DRIVER_RC} without an explicit DRIVER_FAIL line"
fi

# --- Assertions -----------------------------------------------------------

for phase in PHASE1_OK PRECONDITION_OK PHASE2_OK PHASE2_OLD_SESSION_PRESENT_AT_ENDED PHASE3_OLD_SESSION_PRESENT_AT_ENDED; do
    grep -q "^DRIVER: ${phase}" /tmp/test-4-driver.out || fail "missing AD lifecycle phase ${phase}"
done
SESSION_ID="$(sed -n 's/^DRIVER: SESSION_ID //p' /tmp/test-4-driver.out)"
[[ "${SESSION_ID}" =~ ^[a-f0-9-]{36}$ ]] || fail "missing fresh session identity"

# All three launches carry the snapshot pair and replay the same persona
# argument. Check whole elements in the JSON record, independent of quoting.
INSTANCE="$(printed personaInstanceId "${DRIVER_KEY}")"
jq -se --arg id "${INSTANCE}" --arg cwd "$(realpath -e -- "${DRIVER_WORKING_DIRECTORY}")" \
    --arg path "${PROMPT_FILE}" --arg flag --append-system-prompt-file '
    length == 3 and all(.[]; .instance_id == $id and .cwd == $cwd and
      (.argv | map(select(startswith($flag))) == [$flag] and .[index($flag) + 1] == $path))
' "${LAUNCHES}" > /dev/null || fail "expected fresh, resumed and held-startup launches naming only ${PROMPT_FILE}"

test -f "${LAUNCH_ARGS_FILE}" \
    || fail "launch arguments: the stub recorded no launch (${LAUNCH_ARGS_FILE} is absent)"
LAUNCH_COUNT="$(wc -l < "${LAUNCH_ARGS_FILE}")"
[ "${LAUNCH_COUNT}" -eq 3 ] \
    || fail "launch arguments: expected 3 recorded launches (fresh, resumed, unanswered startup hold), found ${LAUNCH_COUNT}: $(cat "${LAUNCH_ARGS_FILE}")"
launch_no=0
for launch_label in fresh resumed held-startup; do
    launch_no=$((launch_no + 1))
    launch_line="$(sed -n "${launch_no}p" "${LAUNCH_ARGS_FILE}")"
    if (( launch_no > 1 )); then
        [[ " ${launch_line} " == *" --resume ${SESSION_ID} "* ]] \
            || fail "${launch_label}: launch lacks --resume with the fresh session identity"
    fi
    [[ "${launch_line}" != *--dangerously-load-development-channels* && "${launch_line}" != *server:slack-channel-router* ]] \
        || fail "${launch_label}: launch carried channel arguments"
    [[ "$(grep -o -- '--append-system-prompt-file' <<< "${launch_line}" | wc -l)" == 1 ]] \
        || fail "${launch_label}: launch needs exactly one composed prompt path"
    printf '%s\n' "${launch_line}" | grep -Eq '(^| )--system-prompt-snapshot off( |$)' \
        || fail "launch arguments: the ${launch_label} launch lacks adjacent '--system-prompt-snapshot off': ${launch_line}"
    # The one prompt path is the persona's Persona Prompt File (SR-5.1), the
    # same for every launch (SR-4.6: it depends only on the key).
    named=""
    [[ " ${launch_line} " =~ \ --append-system-prompt-file\ ([^ ]+)\  ]] && named="${BASH_REMATCH[1]}"
    [[ "${named}" == "${PROMPT_FILE_Q}" ]] \
        || fail "${launch_label}: launch names --append-system-prompt-file '${named}', not the persona's Persona Prompt File ${PROMPT_FILE} (the Shared Prompt File is ${SHARED_PROMPT_FILE})"
    [[ -f "${PROMPT_FILE}" && ! -L "${PROMPT_FILE}" ]] \
        || fail "${launch_label}: the Persona Prompt File ${PROMPT_FILE} the launch names is missing or not a regular file"
done

# 5. That file was written by the driver's launch prompt preparer
#    (createLaunchPromptPreparer) as a 0600 file holding the Tag Description
#    only, since the driver's configuration sets no operator file.
prompt_mode="$(stat -c %a -- "${PROMPT_FILE}")"
[[ "${prompt_mode}" == 600 ]] \
    || fail "prompt file: the Persona Prompt File ${PROMPT_FILE} has mode ${prompt_mode}, not 600"
printf '%s' "${TAG_DESCRIPTION}" | cmp -s - "${PROMPT_FILE}" \
    || fail "prompt file: the Persona Prompt File ${PROMPT_FILE} does not hold exactly the Tag Description"

printf '%s\n' "${DRIVER_OUT}" | grep -q '^DRIVER: STARTUP_HOLD_UNANSWERED_OK' \
    || fail "the startup hold was automatically answered"
echo "PASS: ${TEST_NAME}"
