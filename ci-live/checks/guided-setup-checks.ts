import type { CheckContext } from './context.ts'
import { fail, Findings, skipped, type CheckDef, type CheckResult } from './framework.ts'
import { CODEX_LOGIN_RECOVERY } from '../lib/codex-auth.ts'
import { describeError } from '../lib/errors.ts'
import { appendGuidedDetails } from '../lib/guided-diagnostics.ts'

function withFailureDetails(ctx: CheckContext, result: CheckResult): CheckResult {
  if (result.status === 'FAIL') appendGuidedDetails(ctx.guided?.failureDetails?.() ?? [], ctx.log, result)
  return result
}

export const GUIDED_CHECKS: CheckDef<CheckContext>[] = (['claude', 'codex'] as const).map(agent => ({
  id: `GS-${agent}`, title: `Guided Setup from ${agent}: a newly configured Codex Bot follows its generated instructions`,
  needs: ['workspace'], row: null, blocking: true,
  async run(ctx) {
    const f = new Findings()
    if (!f.expect(ctx.guided !== undefined, 'Codex admission or Guided Setup driver unavailable')) return f.result()
    let result
    try { result = await ctx.guided!.run(agent, ctx) }
    catch (error) { return withFailureDetails(ctx, fail(`threw ${describeError(error)}`, [])) }
    for (const problem of result.problems) f.expect(false, problem)
    for (const evidence of result.evidence) f.add(evidence)
    return withFailureDetails(ctx, f.result())
  },
}))

export const guidedCompleteCheck: CheckDef<CheckContext> = {
  id: 'GS-complete', title: 'SR-17.4: both native Guided Setup paths completed; MI instruction review required', row: null, needs: ['workspace'], always: true, blocking: true,
  async run(ctx) {
    if (!ctx.guided) return skipped('Guided Setup was not selected; SR-17.4 not established')
    const f = new Findings()
    f.expect(await ctx.guided.close(), CODEX_LOGIN_RECOVERY)
    f.expect(ctx.guided.complete(ctx.runId), 'SR-17.4 incomplete: both Guided Setup paths must pass in this run')
    f.add('instructionsReviewRequired=true; MI must review both retained instructions files and advisory items before SR-17.4 sign-off')
    return withFailureDetails(ctx, f.result())
  },
}
