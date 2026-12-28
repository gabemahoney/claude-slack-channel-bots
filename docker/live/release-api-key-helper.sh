#!/bin/sh
# Native Claude apiKeyHelper IPC only. Never invoked by an Agent tool or a log collector.
test -n "${CSCB_RELEASE_API_KEY:-}" || exit 1
printf '%s' "$CSCB_RELEASE_API_KEY"
