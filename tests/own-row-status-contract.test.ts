/** Prevent b.qky's get-shaped status fixtures from masking the regression. */
import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { cannedStatusResult, makeStubClient, cannedOk, STATUS_RESULT_FIELDS } from './test-helpers/agent-director-stub.ts'
import { RESUME_SETTLED_WORKING_AT, settledResumeStatus } from './test-helpers/ad-settled-status.ts'

test('own-row status fixtures contain only fields in the bundled AD StatusResult', () => {
  // Read-only contract source, agent-director 0.22.0-rc.3 dist/types.d.ts:659-776.
  const path = new URL('../node_modules/agent-director/dist/types.d.ts', import.meta.url)
  const source = ts.createSourceFile(path.pathname, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
  const contract = source.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === 'StatusResult')
  if (!contract || !ts.isInterfaceDeclaration(contract)) throw new Error('bundled AD StatusResult not found')
  const fields = contract.members.map(member => {
    if (!member.name) throw new Error('unnamed bundled AD StatusResult member')
    return member.name.getText(source)
  })
  expect(fields).toContain('state')
  expect(fields).toContain('launch_started_at')
  expect(fields).not.toContain('state_changed_at')
  expect(Object.keys(STATUS_RESULT_FIELDS).sort()).toEqual(fields.sort())
  for (const row of [cannedStatusResult(), cannedStatusResult({ state: 'pending', launch_started_at: undefined }),
    ...[0, 680, 681, 1202, 1546, 2702, RESUME_SETTLED_WORKING_AT].map(at => settledResumeStatus(at, 120_000))]) {
    expect(Object.keys(row).filter(field => !fields.includes(field))).toEqual([])
  }
  expect(settledResumeStatus(0, 120_000)).toMatchObject({ state: 'pending', launch_started_at: new Date(120_000).toISOString() })
  expect(settledResumeStatus(2702, 120_000).state).toBe('pending')
  expect(Object.hasOwn(settledResumeStatus(2702, 120_000), 'launch_started_at')).toBe(false)
  expect(settledResumeStatus(RESUME_SETTLED_WORKING_AT, 120_000).state).toBe('working')
})

test.each(['builder', 'statusFn', 'statusResult', 'statusQueue'] as const)(
  'own-row %s rejects a get-only timestamp even through structural typing', async via => {
    const invalid = { ...cannedStatusResult({ state: 'pending', launch_started_at: undefined }),
      state_changed_at: new Date(121_546).toISOString() }
    if (via === 'builder') {
      expect(() => cannedStatusResult(invalid)).toThrow('status fixture carries get-only state_changed_at')
      return
    }
    const client = makeStubClient(via === 'statusFn' ? { statusFn: () => invalid }
      : via === 'statusResult' ? { statusResult: invalid } : { statusQueue: [cannedOk(invalid)] })
    await expectRejectionToThrow(client.status({ instance_id: 'cscb_alpha' }), 'status fixture carries get-only state_changed_at')
  },
)
