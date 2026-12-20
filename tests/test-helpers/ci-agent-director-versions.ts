/** Moving CI release identity. Fixed/floor fixtures do not load this module. */
import { readFileSync } from 'node:fs'

const CI_AD_PINS = readFileSync(new URL('../../docker/Dockerfile.test.base', import.meta.url), 'utf8')
function ciAdPin(name: string): string {
  const matches = [...CI_AD_PINS.matchAll(new RegExp(`^ARG ${name}=(\\S+)$`, 'gm'))]
  if (matches.length !== 1) throw new Error(`ci-agent-director-versions: expected one ${name} pin`)
  return matches[0]![1]!
}

export const CI_AD_RUNTIME_VERSION = ciAdPin('AD_VERSION')
export const CI_AD_RUNTIME_COMMIT = ciAdPin('AD_COMMIT')
export const CI_AD_CLIENT_VERSION = ciAdPin('AD_CLIENT_VERSION')
export const CI_AD_BINARY_SHA256 = ciAdPin('AD_SHA256')
export const CI_AD_ADMIN_SHA256 = ciAdPin('AD_ADMIN_SHA256')
export const CI_AD_INSTALLER_SHA256 = ciAdPin('AD_INSTALL_SH_SHA256')
export const CI_AD_CLIENT_SHA256 = ciAdPin('AD_CLIENT_TGZ_SHA256')
export const CI_AD_CLIENT_INTEGRITY = ciAdPin('AD_CLIENT_INTEGRITY')
