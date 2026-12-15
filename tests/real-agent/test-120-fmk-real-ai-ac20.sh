#!/usr/bin/env bash
# One selected-model trial, complete fresh and resumed Typed phases.
# The unchanged heavy matrix invokes this maintained script for trials 1,2,3.
set -euo pipefail
TEST_NAME="test-120-fmk-real-ai-ac20"
AI_CRITERION=20
source "$(dirname "$0")/ai-scenario.sh"
