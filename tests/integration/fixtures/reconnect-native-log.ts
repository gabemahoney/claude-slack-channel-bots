// Captured evidence data is TypeScript so the harness's source audit scans it.
export const nativeReconnectLog = {
  "source": "j20261202231949-7048e9/run.log:60-79; archived server.log lines, with only the archive's '  | ' framing removed",
  "lines": [
    "[2026-12-02T23:20:48.108Z] [slack] spawnForPersona: ErrInstanceIdCollision for \"mcp\" (key=mcp) — fetching current state",
    "[2026-12-02T23:20:48.124Z] [slack] delivery-launch-first-waiting: {\"key\":\"mcp\",\"session_id\":\"fd18fba1-4953-40d4-8580-d86be646bc17\",\"at\":1796253648124}",
    "[2026-12-02T23:20:48.125Z] [slack] spawnForPersona: collision resolved, state=waiting for \"mcp\" (key=mcp)",
    "[2026-12-02T23:20:48.177Z] [slack] RAW message event persona=mcp: {\"type\":\"message\",\"channel\":\"D0MCP\",\"channel_type\":\"im\",\"user\":\"U0MCP\",\"text\":\"server restart reconnect\",\"ts\":\"1796253648.137626\"}",
    "[2026-12-02T23:20:48.183Z] [slack] message-received: persona=\"mcp\" (key=mcp) source=slack chat_id=\"D0MCP\" ts=\"1796253648.137626\" sender_id=\"U0MCP\"",
    "[2026-12-02T23:20:48.390Z] [slack] delivery-launch-observed: {\"key\":\"mcp\",\"session_id\":\"fd18fba1-4953-40d4-8580-d86be646bc17\",\"at\":1796253648390}",
    "[2026-12-02T23:20:48.397Z] [slack] spawnForPersona: ErrJsonlNeverWritten message=\"spawn cscb_mcp session fd18fba1-4953-40d4-8580-d86be646bc17 has produced no transcript on disk (tried fallback /tmp/test-37-fmk-real-mcp.VoJ3fk/home/.claude/projects/-tmp-test-37-fmk-real-mcp-VoJ3fk-work-mcp/fd18fba1-4953-40d4-8580-d86be646bc17.jsonl (stat /tmp/test-37-fmk-real-mcp.VoJ3fk/home/.cla…\" on resume for \"mcp\" (key=mcp) — a reuse spawn of the same id follows; nothing is deleted",
    "[2026-12-02T23:20:48.438Z] [slack] reuseSpawnForPersona: reuse-spawned \"mcp\" (key=mcp) instanceId=cscb_mcp — a fresh conversation on its own id; its Claude row retains its AD life and prior sessions",
    "[2026-12-02T23:20:48.438Z] [slack] spawnForPersona: \"mcp\" (key=mcp) reuse spawn pre_trust=ok (logged only)",
    "[2026-12-02T23:20:48.438Z] [slack] unavailable-retry: persona=mcp armed in pending-only mode (pending-row) — first retry in 30 s",
    "[2026-12-02T23:20:48.439Z] [slack] startupSessionManager: complete — 1 persona(s): 0 resumed, 0 fresh-spawned, 0 fresh-after-amnesia, 0 fresh-after-inconclusive-amnesia, 1 reconnected, 0 no-op, 0 failed, 0 not brought up, 0 not reconnected, 0 latched, 0 retrying, 0 waiting on a live-row sequence, 0 held on invalid flags, 0 fresh as retired keys",
    "[2026-12-02T23:20:48.892Z] [slack] Session \"cfd5e5c7-9bc6-4bc3-9ed3-0abf44fdc0ce\" initialized",
    "[2026-12-02T23:20:48.892Z] [slack]   Client: {\"name\":\"claude-code\",\"title\":\"Claude Code\",\"version\":\"2.1.296\",\"websiteUrl\":\"https://claude.com/claude-code\",\"description\":\"Anthropic's agentic coding tool\"}",
    "[2026-12-02T23:20:48.892Z] [slack]   Capabilities: {\"elicitation\":{\"form\":{},\"url\":{}},\"roots\":{\"listChanged\":true}}",
    "[2026-12-02T23:20:48.945Z] [registry] Mapped MCP session ID \"cfd5e5c7-9bc6-4bc3-9ed3-0abf44fdc0ce\" to persona=mcp",
    "[2026-12-02T23:20:48.945Z] [slack] Session connected: persona \"mcp\" (key=mcp) cwd=\"/tmp/test-37-fmk-real-mcp.VoJ3fk/work/mcp\"",
    "[2026-12-02T23:20:49.455Z] [slack] delivery-launch-observed: {\"key\":\"mcp\",\"session_id\":\"61ca52fd-7f57-459b-9f63-64542f588da4\",\"at\":1796253649455}",
    "[2026-12-02T23:20:49.455Z] [slack] delivery-launch-first-waiting: {\"key\":\"mcp\",\"session_id\":\"61ca52fd-7f57-459b-9f63-64542f588da4\",\"at\":1796253649455}",
    "[2026-12-02T23:20:50.546Z] [slack] delivery persona=mcp: wait_turn_raced: AD completed the hand-over with its documented turn-boundary race",
    "[2026-12-02T23:20:50.548Z] [slack] message-delivered: persona=\"mcp\" (key=mcp) source=slack chat_id=\"D0MCP\" ts=\"1796253648.137626\" sender_id=\"U0MCP\" at=1796253650548 wait_ms=2370"
  ]
} as const

