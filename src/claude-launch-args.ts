import { posix as pathPosix } from 'node:path'

export const MODEL_ARG_PREFIX = '--model='
export const EFFORT_ARG_PREFIX = '--effort='

/** Narrow lexical path rule, retaining the filesystem-root anchor and glob. */
export function memoryReadAllowRuleForFolder(folder: string): string {
  const abs = pathPosix.join(folder, 'projects/*/memory/**')
  return `Read(//${abs.replace(/^\/+/, '')})`
}

export interface ClaudeLaunchArgsInput {
  mcpConfigPath: string
  personaPromptPath: string
  lexicalAgentFolder: string
  replyToolAllowRule: string
  freshSystemPrompt?: boolean
  model?: string
  effort?: string
}

export function buildClaudeLaunchArgs(input: ClaudeLaunchArgsInput): string[] {
  return [
    '--mcp-config', input.mcpConfigPath,
    '--append-system-prompt-file', input.personaPromptPath,
    '--allowedTools', input.replyToolAllowRule, memoryReadAllowRuleForFolder(input.lexicalAgentFolder),
    '--disallowedTools', 'AskUserQuestion',
    ...(input.model === undefined ? [] : [`${MODEL_ARG_PREFIX}${input.model}`]),
    ...(input.effort === undefined ? [] : [`${EFFORT_ARG_PREFIX}${input.effort}`]),
    ...(input.freshSystemPrompt === false ? [] : ['--system-prompt-snapshot', 'off']),
  ]
}
