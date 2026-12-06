#!/usr/bin/env bash
# Moved test-42 custody/Final claim; heavy native lane only.
set -euo pipefail
TEST_NAME="test-105-fmk-real-covered-current"
source "$(dirname "$0")/../integration/lib/scenario.sh"
source "$(dirname "$0")/../integration/lib/real-scenario.sh"
source "$(dirname "$0")/covered-custody.sh"
custody_prepare current
custody_push head
wait_until 180 'current head lacks actual non-Final AD custody across the native gate' custody_ctl held
# Only the seed tool is released. No AD hook, receipt or state is fabricated.
custody_ctl release seed
wait_until 180 'current head lacks bound Final without a legacy receipt during a native turn' custody_ctl final head
custody_ctl release head
wait_until 180 'current head native intake/reminders did not finish' custody_ctl quiet
stop_server --stop-bots
real_finish "${REAL_KEY}"
echo "PASS: ${TEST_NAME}"
