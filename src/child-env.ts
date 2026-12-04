/** CSCB's credentials are never inherited by a child process. */
export function isCscbSecretName(name: string): boolean {
  return /^SLACK_.*(?:TOKEN|SECRET)$/i.test(name)
}

const DAEMON_MARKER = '_CLI_DAEMON_CHILD'
const CALLER_ID = 'AGENT_DIRECTOR_INSTANCE_ID'
const CALLER_CONFIG_DIR = 'CLAUDE_CONFIG_DIR'

/** Copy the host environment without the starter's identity or Claude folder. */
export function childEnv(
  source: NodeJS.ProcessEnv,
  { daemonChild = false }: { daemonChild?: boolean } = {},
): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(source).filter(([name]) =>
      !isCscbSecretName(name) && name !== CALLER_ID && name !== CALLER_CONFIG_DIR && name !== DAEMON_MARKER),
  )
  if (daemonChild) env[DAEMON_MARKER] = '1'
  return env
}

/** Clean the environment the agent-director library reads on each call. */
export function scrubProcessEnv(
  env: NodeJS.ProcessEnv = process.env,
  { keepDaemonMarker = false }: { keepDaemonMarker?: boolean } = {},
): void {
  for (const name of Object.keys(env)) {
    if (isCscbSecretName(name) || name === CALLER_ID || name === CALLER_CONFIG_DIR || (name === DAEMON_MARKER && !keepDaemonMarker)) {
      delete env[name]
    }
  }
}
