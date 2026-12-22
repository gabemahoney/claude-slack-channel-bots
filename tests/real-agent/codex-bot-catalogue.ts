/** Closed Test 78 diagnostic vocabulary. Importing performs no I/O. */
export const BOT_LEGS = [
  'delivery-strict', 'delivery-open', 'tools', 'files', 'relay-allow', 'relay-deny', 'question',
  'schedule-interject', 'reminder', 'reminder-opt-out', 'instructions-shared', 'instructions-own', 'instructions-agent',
  'restart-server', 'restart-clean', 'restart-stop-start', 'restart-death', 'mcp-recovery',
  'switch-claude', 'switch-codex', 'n3',
] as const
export type BotLeg = typeof BOT_LEGS[number]
/** Reviewed assertion/exception literals only. New reasons need review here. */
export const BOT_EVIDENCE_FAILURE_REASONS = [
  'aborted-after-failed-leg',
  'acceptance-invalid',
  'accepted-history-invalid',
  'ad-completion-trail-missing',
  'ad-not-ready',
  'ad-not-waiting',
  'ad-observation-failed',
  'ad-readiness-executable-unavailable',
  'ad-readiness-resume-goal',
  'ad-readiness-unknown',
  'ad-readiness-version-unqualified',
  'ad-row-binding-invalid',
  'ad-trail-missing',
  'agent-switch-not-fresh',
  'allowed-probe-content-missing',
  'attributed-send-invalid',
  'code-mode-host-unavailable',
  'completion-chain-invalid',
  'completion-input-missing',
  'completion-output-missing',
  'completion-receipt-mismatch',
  'completion-start-missing',
  'completion-time-invalid',
  'completion-usage-missing',
  'completion-window-invalid',
  'contained-transport-unavailable',
  'continuation-reply-missing',
  'continuation-turn-incomplete',
  'conversation-behavior-invalid',
  'conversation-identity-invalid',
  'credential-probe-match',
  'credential-probe-unavailable',
  'cross-bot-or-duplicate-intake',
  'cross-bot-post',
  'delivery-mode-destination-invalid',
  'delivery-mode-order-invalid',
  'delivery-mode-population-invalid',
  'download-request-log-missing',
  'downloaded-content-missing',
  'duplicate-or-uncertain-send',
  'durable-receipt-missing-or-duplicate',
  'durable-session-mismatch',
  'edit-effect-missing',
  'evidence-append-in-progress',
  'evidence-unavailable-or-rejected',
  'exact-input-missing',
  'file-transfer-evidence-invalid',
  'first-delivery-dispatch-invalid',
  'first-delivery-launch-invalid',
  'first-delivery-proof-invalid',
  'first-delivery-receipt-invalid',
  'first-delivery-run-invalid',
  'fixed-parts-missing',
  'fresh-conversation-missing',
  'history-content-missing',
  'history-request-missing',
  'image-required',
  'instruction-baseline-unverified',
  'instruction-edit-conversation-missing',
  'instruction-edit-source-missing',
  'instruction-resumed-conversation-missing',
  'launch-options-missing',
  'login-mount-required',
  'long-prompt-tail-missing',
  'mcp-recovery-checkpoint-missing',
  'mcp-recovery-cross-post',
  'mcp-recovery-init-before-input',
  'mcp-recovery-init-order-invalid',
  'mcp-recovery-init-unbound',
  'mcp-recovery-input-not-first',
  'mcp-recovery-input-order-invalid',
  'mcp-recovery-log-boundary-lost',
  'mcp-recovery-log-invalid',
  'mcp-recovery-native-changed',
  'mcp-recovery-new-admission-ambiguous',
  'mcp-recovery-new-admission-missing',
  'mcp-recovery-old-admission-missing',
  'mcp-recovery-old-session-missing',
  'mcp-recovery-persona-changed',
  'mcp-recovery-port-changed',
  'mcp-recovery-reply-missing',
  'mcp-recovery-reply-session-invalid',
  'mcp-recovery-server-identity-invalid',
  'mcp-recovery-server-unchanged',
  'mcp-recovery-session-reused',
  'native-binding-changed',
  'native-binding-invalid',
  'native-completion-invalid',
  'native-completion-missing',
  'native-launch-unobserved',
  'native-not-idle',
  'native-ownership-invalid',
  'native-path-escaped',
  'native-policy-missing',
  'native-reaction-effect-missing',
  'native-record-incomplete',
  'native-record-invalid',
  'native-relaunch-missing',
  'native-take-invalid',
  'native-take-missing-or-duplicate',
  'native-tool-result-invalid',
  'native-tool-result-missing',
  'native-version-mismatch',
  'output-destination-or-count-invalid',
  'output-window-invalid',
  'own-post-missing',
  'own-turn-binding-missing',
  'own-turn-missing',
  'packed-package-required',
  'peer-durable-receipt-missing',
  'peer-fixed-parts-missing',
  'peer-not-ready',
  'peer-receipt-missing',
  'permission-action-missing',
  'permission-click-invalid',
  'permission-command-invalid',
  'permission-decision-invalid',
  'permission-destination-invalid',
  'permission-effect-invalid',
  'permission-request-missing',
  'permission-slack-prompt-missing',
  'permission-summary-invalid',
  'private-ad-required',
  'private-directory-required',
  'private-evidence-required',
  'reaction-binding-invalid',
  'reaction-order-invalid',
  'reaction-sequence-invalid',
  'receipt-binding-or-order-invalid',
  'reminder-count-invalid',
  'reminder-input-incomplete',
  'reminder-opt-out-not-applied',
  'reminder-provenance-invalid',
  'reply-destination-or-count-invalid',
  'required-leg-failed',
  'required-leg-missing-or-duplicate',
  'resume-session-missing',
  'routing-expectations-missing',
  'running-agent-replaced-before-launch',
  'server-restarted-native-launch',
  'slack-tool-effect-missing',
  'source-count-invalid',
  'source-order-invalid',
  'spawn-and-resume-evidence-missing',
  'stale-tool-prompt:download_attachment',
  'stale-tool-prompt:edit_message',
  'stale-tool-prompt:fetch_messages',
  'stale-tool-prompt:react',
  'stale-tool-prompt:reply',
  'stale-tool-prompt:set_channel_delivery',
  'stale-tool-prompt:unknown',
  'state-not-private',
  'stop-start-bots-not-stopped',
  'stop-start-server-missing',
  'switch-automatic-restart-enabled',
  'switch-input-already-dispatched',
  'switch-launch-invalid',
  'switch-old-life-not-ended',
  'switch-pause-refused',
  'switch-queued-input-changed',
  'switch-queued-input-lost',
  'switch-queued-input-missing',
  'switch-queued-proof-missing',
  'switch-receipt-missing-or-duplicate',
  'switch-receipt-wrong-life',
  'switch-revived-conversation',
  'switch-send-wrong-life',
  'switch-stub-binding-invalid',
  'switch-stub-receipt-invalid',
  'switch-waiting-notice-invalid',
  'tool-permission-count-invalid',
  'tool-permission-invalid',
  'tool-window-invalid',
  'transition-before-missing',
  'transition-boundary-lost',
  'transition-conversation-changed',
  'transition-resume-missing',
  'transition-window-invalid',
  'typed-fifo-invalid',
  'unexpected-ad-permission',
  'unexpected-native-launch-argument',
  'unexpected-output-count',
  'unexpected-slack-permission',
  'unexpected-tool-prompt:download_attachment',
  'unexpected-tool-prompt:edit_message',
  'unexpected-tool-prompt:fetch_messages',
  'unexpected-tool-prompt:react',
  'unexpected-tool-prompt:reply',
  'unexpected-tool-prompt:set_channel_delivery',
  'unknown-bot-assertion',
  'unknown-leg',
  'upload-evidence-invalid',
  'upload-native-reply-count-invalid',
  'usage-bindings-missing',
  'usage-missing',
] as const

export const BOT_UNKNOWN_REASON = 'evidence-unavailable-or-rejected'

export const BOT_OUTPUT_COUNT_MAX = 4096
export const BOT_OUTPUT_OVER_LIMIT = 'over-limit'
export type BotOutputCount = number | typeof BOT_OUTPUT_OVER_LIMIT
export const BOT_UNMATCHED_OUTPUT_MAX = 8
export const BOT_OUTPUT_METHODS = ['postMessage', 'completeUploadExternal'] as const
export const BOT_OUTPUT_RESULTS = ['ok', 'failed'] as const
export const BOT_OUTPUT_POSTERS = ['codex-bot', 'peer', 'server', 'other'] as const
export const BOT_OUTPUT_DESTINATIONS = ['expected-channel', 'expected-dm', 'other'] as const
export interface BotUnmatchedOutput {
  method: typeof BOT_OUTPUT_METHODS[number]; result: typeof BOT_OUTPUT_RESULTS[number]
  poster: typeof BOT_OUTPUT_POSTERS[number]; noticeKind: 'unrecorded' | null
  destination: typeof BOT_OUTPUT_DESTINATIONS[number]
}
export interface BotOutputBreakdown {
  matched: BotOutputCount; unmatched: BotUnmatchedOutput[]; omitted: BotOutputCount
}
export interface BotOutputPopulation {
  outputCount: BotOutputCount; expectedOutputCount: BotOutputCount; outputBreakdown: BotOutputBreakdown
}
export const BOT_RETENTION_FAILURE_CLASSES = [
  'stage-import', 'stage-arguments', 'stage-destination', 'stage-window', 'stage-input-containment',
  'package-resolution', 'package-containment', 'redactor-load', 'ad-binary-resolution', 'ad-binary-containment',
  'capture-root', 'capture-parent', 'capture-parent-alias', 'credential-scan', 'credential-detector',
  'redactor-execution', 'stage-sink', 'owner-bookkeeping', 'unknown',
] as const
export type BotRetentionFailureClass = typeof BOT_RETENTION_FAILURE_CLASSES[number]

export const BOT_SCAN_REFUSALS = ['known-literal', 'known-json-escaped', 'known-uri-encoded', 'invalidated', 'unseeded'] as const
export const BOT_SCAN_ARTIFACTS = ['reasons', 'stub-record', 'queue-journal', 'bindings', 'server-log', 'shim-log',
  'send-exit-log', 'bot-tree', 'ad-get', 'rollout', 'launch-args', 'artifact-name', 'other'] as const
export const BOT_SCAN_FIELDS = ['access', 'refresh', 'identity', 'account', 'api', 'login-owner',
  'token-type', 'oauth-issuer', 'oauth-client-id', 'other-sensitive'] as const
export const BOT_SCAN_LENGTHS = ['1-3', '4-7', '8-15', '16-31', '32-63', '64+'] as const
export const BOT_SCAN_LINE_MAX = 4096
export interface BotScanFacts {
  scanRefusal: typeof BOT_SCAN_REFUSALS[number]
  scanArtifact: typeof BOT_SCAN_ARTIFACTS[number]
  scanField: typeof BOT_SCAN_FIELDS[number] | null
  scanLength: typeof BOT_SCAN_LENGTHS[number] | null
  scanLine: number | null
}


export const BOT_HEADER_ACCOUNT = ['known-account', 'unknown', 'absent', 'unmaskable'] as const
export const BOT_HEADER_USER = ['known-account', 'unknown', 'absent', 'unmaskable', 'known-access', 'known-refresh', 'known-identity', 'known-api',
  'known-login-owner', 'known-token-type', 'known-oauth-issuer', 'known-oauth-client-id', 'known-other-sensitive'] as const
export type BotScanMatch = [BotScanFacts['scanArtifact'], NonNullable<BotScanFacts['scanField']>,
  'known-literal' | 'known-json-escaped' | 'known-uri-encoded', NonNullable<BotScanFacts['scanLength']>]
export const BOT_SCAN_MATCH_MAX = 16
// The full closed tuple product bounds the diagnostic count without retaining values.
export const BOT_SCAN_MATCH_COUNT_MAX = 2340
export interface BotScanDiagnostics {
  headerAccount: typeof BOT_HEADER_ACCOUNT[number]
  headerUser: typeof BOT_HEADER_USER[number]
  scanMatchCount: number
  scanMatchSet: BotScanMatch[]
}

export function botHeaderFactRank(value: string) {
  return value === 'unmaskable' ? 4 : value.startsWith('known-') && value !== 'known-account' ? 3
    : value === 'known-account' ? 2 : value === 'unknown' ? 1 : 0
}
