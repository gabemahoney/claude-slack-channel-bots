/** Development kit settings. Secret values are never read by the driver. */
export const JOBSCHED = '/home/horde/projects/sysadmin-project/box_admin_dev/box_admin_horde/job-scheduler/bin/jobsched'
export const CHANNEL = 'C0B1ZJJLJ9M'
export const BOT = 'horde_dev_claude_slack_channel_bots'
// Host labels documented by job-scheduler's README (Configuration).
export const BURST_HOSTS = ['gmahoney-test', 'gmahoney-test3'] as const
// A host mutex would not exclude other bots' jobs; bursts use host exclusivity.
export const BURST_HOST_MUTEX: string | null = null
// One timing batch per run; jobsched separately owns its global host limit.
export const BURST_PARALLEL_LIMIT = 1
export type BurstIsolation = 'exclusive-parallel' | 'exclusive-serial' | 'exclusive-per-host' | 'shared-per-host'
// Parallel and pinned exclusive spellings remain placement aliases for one batch.
// The shared spelling is read for diagnosis only; timing submission refuses it.
export const BURST_ISOLATION: BurstIsolation = 'exclusive-per-host'
export const CLAUDE_SECRET = 'env:ANTHROPIC_API_KEY:CI_ANTHROPIC_API_KEY'
export const CODEX_HOST = 'gmahoney-test2'
export const CODEX_MODEL = 'gpt-6.1-sol'
// Fixed integration inventory; each script owns a separate login-bearing shard.
export const CODEX_GATE_SCRIPTS = ['test-41-fmk-real-codex.sh', 'test-78-fmk-real-codex-bot.sh'] as const
export const CODEX_CI_ARGS = ['--shards', '2', ...CODEX_GATE_SCRIPTS]
export const PARTS = ['bursts', 'heavy', 'codex'] as const
export type Part = typeof PARTS[number]
