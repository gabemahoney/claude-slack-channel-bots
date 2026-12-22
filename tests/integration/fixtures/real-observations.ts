/** Credential masking and structured AD observations for real scenarios. */
import { existsSync, readFileSync } from 'node:fs'
/** Mask runtime credentials before bounding or printing retained UI evidence. */
export function redactRealObservation(text: string, env: Record<string, string | undefined>): string {
  const secrets = Object.entries(env).filter(([name, value]) => /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|AUTH/i.test(name) && value).flatMap(([, value]) => [value!, JSON.stringify(value).slice(1, -1)])
  for (const secret of [...new Set(secrets)].sort((a, b) => b.length - a.length)) text = text.replaceAll(secret, '<redacted>')
  return text
}
if (import.meta.main) {
  try {
    if (!existsSync('/etc/cscb-ci-image')) throw new Error('CI image required')
    const command = process.argv[2]
    if (command === 'capture-life' || command === 'wait-life-exit') {
      const { captureLiveLife, waitForLifeExit, ExitBarrierError } = await import('./ended-life.ts')
      try {
        const evidence = JSON.parse(readFileSync(process.argv[3]!, 'utf8'))
        if (command === 'capture-life') console.log(JSON.stringify(captureLiveLife(evidence)))
        else await waitForLifeExit(evidence)
      } catch (error) {
        // The shared barrier admits only fixed labels, numbers and errno codes.
        console.error(`FAIL: real life observation: ${error instanceof ExitBarrierError ? error.message : 'invalid life evidence'}`)
        process.exit(1)
      }
    } else {
      const { checkedDiagnosticText, projectFailureState } = await import('../../real-agent/ai-failure-diagnostics.ts')
      const status = JSON.parse(readFileSync(command!, 'utf8'))
      console.log(checkedDiagnosticText(`recorded: AD state ${JSON.stringify(projectFailureState(status))}`))
    }
  } catch { console.error('recorded: AD state diagnostic unavailable'); process.exit(1) }
}
