/** Exact common inputs for collab1 commit comparison and safe diagnostics.
 * This inventory must be usable from the standalone remote kit. */
export const CODEX_LOGIN_HELPERS = ['ci-live/lib/codex-auth.ts', 'ci-live/lib/codex-login-bridge.ts', 'ci-live/lib/credential-text.ts'] as const
export const CODEX_AUTH_PROOF = 'scripts/codex-auth-evidence.ts'
export const COLLAB_PROOF_PATHS = ['tests/integration', 'tests/real-agent', 'tests/fixtures', 'tests/test-helpers', 'tests/runner.sh', 'tests/ci-durations.tsv',
  'docker/install-real-codex.sh', 'docker/real-agent-codex-job.sh', 'docker/entrypoint.sh', ...CODEX_LOGIN_HELPERS,
  'ci-live/lib/redact.ts', 'ci-live/lib/strict-names.ts', 'scripts/codex-login.ts', CODEX_AUTH_PROOF] as const
