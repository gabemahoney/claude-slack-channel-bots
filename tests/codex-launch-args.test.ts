import { describe, expect, test } from 'bun:test'
import { parse } from 'smol-toml'
import { MCP_SERVER_NAME } from '../src/config.ts'
import { TAG_DESCRIPTION } from '../src/tag-description.ts'
import { codexArguments } from './real-agent/codex-guards.ts'
import {
  buildCodexAgentArgs, developerInstructionsArg, MAX_LAUNCH_ARGUMENT_BYTES, selectDeveloperInstructionsText,
} from '../src/codex-launch-args.ts'

describe('Codex launch arguments', () => {
  test.each([
    { disableAskUser: undefined }, { disableAskUser: false }, { disableAskUser: true },
    { model: 'gpt-example' }, { effort: 'high' }, { model: 'gpt-example', effort: 'high', disableAskUser: true },
  ])('complete ordered contract %j', options => {
    const args = buildCodexAgentArgs({ mcpServerName: MCP_SERVER_NAME, mcpUrl: 'http://127.0.0.1:4567/mcp',
      key: 'alpha', personaPromptText: 'Instructions', ...options })
    expect(args).toEqual([
      `--config=mcp_servers.${MCP_SERVER_NAME}.url="http://127.0.0.1:4567/mcp"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.http_headers={"X-CSCB-Persona" = "alpha"}`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.reply.approval_mode="approve"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.react.approval_mode="approve"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.edit_message.approval_mode="approve"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.fetch_messages.approval_mode="approve"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.download_attachment.approval_mode="approve"`,
      `--config=mcp_servers.${MCP_SERVER_NAME}.tools.set_channel_delivery.approval_mode="approve"`,
      '--disable=default_mode_request_user_input',
      ...(options.disableAskUser === true ? [] : ['--config=tools.experimental_request_user_input.enabled=false']),
      '--disable=send_message_to_user_async',
      '--config=check_for_update_on_startup=false',
      '--config=notice.hide_rate_limit_model_nudge=true',
      '--config=developer_instructions="Instructions"',
      '--disable=goals',
      '--disable=mentions_v2',
      ...('model' in options ? [`--model=${options.model}`] : []),
      ...('effort' in options ? ['--config=model_reasoning_effort="high"'] : []),
    ]) // Exact equality also excludes approval/sandbox, selectors, prompts and Claude options.
  })

  test('hostile primitive values stay data inside their fixed argument', () => {
    const model = '--profile=other --sandbox=danger-full-access = /tmp/a b'
    const key = 'alpha"\n[hooks]\nrun="x"'
    const mcpUrl = 'http://host/a b?x="\nother=true\0雪'
    const personaPromptText = 'Read /tmp/a\\b\r\n"; --resume=other\n[hooks]\nrun="x"\ud800'
    const effort = 'high"\nlog_dir="/tmp/other"'
    const args = buildCodexAgentArgs({ mcpServerName: MCP_SERVER_NAME, key, mcpUrl, personaPromptText, model, effort })
    expect(args).toHaveLength(18)
    expect(args[16]).toBe(`--model=${model}`)
    const settings = parse(args.filter(arg => arg.startsWith('--config=')).map(arg => arg.slice('--config='.length)).join('\n'))
    expect(settings).toEqual({
      mcp_servers: { [MCP_SERVER_NAME]: { url: mcpUrl, http_headers: { 'X-CSCB-Persona': key }, tools: {
        reply: { approval_mode: 'approve' }, react: { approval_mode: 'approve' }, edit_message: { approval_mode: 'approve' },
        fetch_messages: { approval_mode: 'approve' }, download_attachment: { approval_mode: 'approve' }, set_channel_delivery: { approval_mode: 'approve' },
      } } },
      tools: { experimental_request_user_input: { enabled: false } },
      check_for_update_on_startup: false, notice: { hide_rate_limit_model_nudge: true },
      developer_instructions: Buffer.from(personaPromptText, 'utf8').toString('utf8'), model_reasoning_effort: effort,
    })
    expect(args.filter(arg => arg.startsWith('--disable='))).toEqual([
      '--disable=default_mode_request_user_input', '--disable=send_message_to_user_async', '--disable=goals', '--disable=mentions_v2',
    ])
    for (const arg of args) expect(arg).not.toMatch(/[\0\r\n]/)
  })

  test('Test 41 and the Bot profile keep the same MentionsV2 disable', () => {
    const bot = buildCodexAgentArgs({ mcpServerName: MCP_SERVER_NAME, mcpUrl: 'http://127.0.0.1:4567/mcp',
      key: 'alpha', personaPromptText: 'Instructions' })
    const mentions = (args: string[]) => args.filter(arg => arg === '--disable=mentions_v2')
    expect(mentions(bot)).toEqual(['--disable=mentions_v2'])
    expect(mentions(codexArguments('gpt-example'))).toEqual(mentions(bot))
  })
})

describe('encoded developer instructions limit', () => {
  test('the complete argument including NUL is capped at the approved bound', () => {
    expect(MAX_LAUNCH_ARGUMENT_BYTES).toBe(131072)
    expect(developerInstructionsArg('a"\n')).toBe('--config=developer_instructions="a\\"\\u000a"')
  })

  test.each([['ASCII', 'a', 1], ['escaped newline', '\n', 6], ['multibyte scalar', '雪', 3]] as const)(
    '%s counts the prefix, quoted encoding, UTF-8 bytes and terminating NUL', (_name, unit, encodedBytes) => {
      const overhead = Buffer.byteLength('--config=developer_instructions=""', 'utf8') + 1
      const available = MAX_LAUNCH_ARGUMENT_BYTES - overhead
      const count = Math.floor(available / encodedBytes)
      const text = unit.repeat(count) + 'x'.repeat(available % encodedBytes)
      expect(Buffer.byteLength(developerInstructionsArg(text), 'utf8') + 1).toBe(overhead + count * encodedBytes + available % encodedBytes)
      expect(Buffer.byteLength(developerInstructionsArg(text), 'utf8') + 1).toBe(MAX_LAUNCH_ARGUMENT_BYTES)
      expect(selectDeveloperInstructionsText(text, 'fallback')).toEqual({ text, overflow: false })
      expect(Buffer.byteLength(developerInstructionsArg(text + 'x'), 'utf8') + 1).toBe(MAX_LAUNCH_ARGUMENT_BYTES + 1)
      expect(selectDeveloperInstructionsText(text + 'x', 'fallback')).toEqual({ text: 'fallback', overflow: true })
      if (encodedBytes > 1) expect(text.length).toBeLessThan(available)
    },
  )

  test('the real Tag Description retains ample room in its encoded argument', () => {
    expect(Buffer.byteLength(developerInstructionsArg(TAG_DESCRIPTION), 'utf8') + 1).toBeLessThan(MAX_LAUNCH_ARGUMENT_BYTES / 2)
    expect(selectDeveloperInstructionsText(TAG_DESCRIPTION, 'unused')).toEqual({ text: TAG_DESCRIPTION, overflow: false })
  })
})
