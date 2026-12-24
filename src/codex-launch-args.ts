import { encodeTomlValue } from './toml-value.ts'

export const MAX_LAUNCH_ARGUMENT_BYTES = 131072
export const MCP_PERSONA_HEADER = 'X-CSCB-Persona'

export function developerInstructionsArg(text: string): string {
  return `--config=developer_instructions=${encodeTomlValue(text)}`
}

export function selectDeveloperInstructionsText(text: string, tagDescription: string): { text: string; overflow: boolean } {
  const overflow = Buffer.byteLength(developerInstructionsArg(text), 'utf8') + 1 > MAX_LAUNCH_ARGUMENT_BYTES
  return { text: overflow ? tagDescription : text, overflow }
}

export interface CodexLaunchArgsInput {
  mcpServerName: string
  mcpUrl: string
  key: string
  personaPromptText: string
  disableAskUser?: boolean
  model?: string
  effort?: string
}

/** Each option and its data occupy exactly one argv element. */
export function buildCodexAgentArgs(input: CodexLaunchArgsInput): string[] {
  const server = `mcp_servers.${input.mcpServerName}`
  return [
    `--config=${server}.url=${encodeTomlValue(input.mcpUrl)}`,
    `--config=${server}.http_headers=${encodeTomlValue({ [MCP_PERSONA_HEADER]: input.key })}`,
    `--config=${server}.tools.reply.approval_mode=${encodeTomlValue('approve')}`,
    `--config=${server}.tools.react.approval_mode=${encodeTomlValue('approve')}`,
    `--config=${server}.tools.edit_message.approval_mode=${encodeTomlValue('approve')}`,
    `--config=${server}.tools.fetch_messages.approval_mode=${encodeTomlValue('approve')}`,
    `--config=${server}.tools.download_attachment.approval_mode=${encodeTomlValue('approve')}`,
    `--config=${server}.tools.set_channel_delivery.approval_mode=${encodeTomlValue('approve')}`,
    '--disable=default_mode_request_user_input',
    ...(input.disableAskUser === true ? [] : [`--config=tools.experimental_request_user_input.enabled=${encodeTomlValue(false)}`]),
    '--disable=send_message_to_user_async',
    `--config=check_for_update_on_startup=${encodeTomlValue(false)}`,
    `--config=notice.hide_rate_limit_model_nudge=${encodeTomlValue(true)}`,
    developerInstructionsArg(input.personaPromptText),
    '--disable=goals',
    '--disable=mentions_v2',
    ...(input.model === undefined ? [] : [`--model=${input.model}`]),
    ...(input.effort === undefined ? [] : [`--config=model_reasoning_effort=${encodeTomlValue(input.effort)}`]),
  ]
}
