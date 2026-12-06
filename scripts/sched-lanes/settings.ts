/** Development kit settings. Secret values are never read by the driver. */
export const JOBSCHED = '/home/horde/projects/sysadmin-project/box_admin_dev/box_admin_horde/job-scheduler/bin/jobsched'
export const CHANNEL = 'C0B1ZJJLJ9M'
export const BOT = 'horde_dev_claude_slack_channel_bots'
// Host labels documented by job-scheduler's README (Configuration).
export const BURST_HOSTS = ['gmahoney-test', 'gmahoney-test2', 'gmahoney-test3'] as const
// Set to 'burst' once sysadmin b.aip is deployed; placement then belongs to jobsched.
export const BURST_HOST_MUTEX: string | null = null
export type BurstIsolation = 'exclusive-serial' | 'exclusive-per-host' | 'shared-per-host'
// Change to exclusive-per-host only after jobsched permits per-host exclusivity.
export const BURST_ISOLATION: BurstIsolation = 'exclusive-serial'
export const CLAUDE_SECRET = 'env:ANTHROPIC_API_KEY:CI_ANTHROPIC_API_KEY'
export const CODEX_HOST = 'gmahoney-collab1'
export const CODEX_MODEL = 'gpt-6.1-sol'
export const PARTS = ['bursts', 'heavy', 'codex'] as const
export type Part = typeof PARTS[number]
