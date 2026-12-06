/** Development kit settings. Secret values are never read by the driver. */
export const JOBSCHED = '/home/horde/projects/sysadmin-project/box_admin_dev/box_admin_horde/job-scheduler/bin/jobsched'
export const CHANNEL = 'C0B1ZJJLJ9M'
export const BOT = 'horde_dev_claude_slack_channel_bots'
// Host labels documented by job-scheduler's README (Configuration).
export const BURST_HOSTS = ['gmahoney-test', 'gmahoney-test2', 'gmahoney-test3'] as const
// A host mutex would not exclude other bots' jobs; bursts use host exclusivity.
export const BURST_HOST_MUTEX: string | null = null
// Jobsched caps exclusive reservations plus active jobs at reachable hosts minus one.
export const BURST_PARALLEL_LIMIT = BURST_HOSTS.length - 1
export type BurstIsolation = 'exclusive-parallel' | 'exclusive-serial' | 'exclusive-per-host' | 'shared-per-host'
// Jobsched places concurrent exclusive jobs on separate hosts, preferring empty ones.
export const BURST_ISOLATION: BurstIsolation = 'exclusive-parallel'
export const CLAUDE_SECRET = 'env:ANTHROPIC_API_KEY:CI_ANTHROPIC_API_KEY'
export const CODEX_HOST = 'gmahoney-collab1'
export const CODEX_MODEL = 'gpt-6.1-sol'
export const PARTS = ['bursts', 'heavy', 'codex'] as const
export type Part = typeof PARTS[number]
