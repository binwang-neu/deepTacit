import { test, expect } from 'vitest'
import { compareSkillTrials } from '../src/tacit/evaluation/comparison.ts'
import type { DomainRevision } from '../src/tacit/domain/contracts.ts'
import type { CallReservation } from '../src/tacit/domain/budget.ts'

function fixture() {
  const revisions = [
    { id: 'request-old', kind: 'skill_request', value: { lineageId: 'same' } },
    { id: 'request-new', kind: 'skill_request', value: { lineageId: 'same' } },
    { id: 'old', kind: 'skill_candidate', value: { requestRevisionId: 'request-old' } },
    { id: 'new', kind: 'skill_candidate', value: { requestRevisionId: 'request-new' } },
    ...['baseline', 'current', 'improved'].flatMap((arm, index) => [
      { id: arm, kind: 'skill_trial_request', value: { mode: index ? 'loaded' : 'baseline', input: 'identical task', candidateRevisionId: index === 2 ? 'new' : 'old' } },
      { id: arm + '-output', kind: 'skill_trial', value: { requestRevisionId: arm, execution: { sessionId: arm }, modelCallIds: [arm + '-call'],
        programChecks: { firstFailure: index !== 1 }, output: arm + ' actual output' } },
    ]),
  ].map(item => ({ ...item, caseId: 'case' })) as unknown as DomainRevision[]
  const calls = ['baseline', 'current', 'improved'].map(arm => ({ callId: arm + '-call', sessionId: arm, state: 'settled', provider: 'provider', model: 'model', inputTokens: 10, outputTokens: 5, at: '2026-11-16T00:00:00Z', settledAt: '2026-11-16T00:00:01Z', budgetId: 'b', caseId: 'case', request: { protocol: 'responses', transport: 'network', endpoint: 'https://fixture.example.com/v1/responses', digest: '0'.repeat(64), policyEvents: [] }, result: { digest: '0'.repeat(64), tools: [] } })) as CallReservation[]
  const plan = { schema: 'deeptacit.three-arm-comparison.v1', id: 'comparison', caseId: 'case', model: { provider: 'provider', model: 'model' },
    baselineRequestRevisionId: 'baseline', currentRequestRevisionId: 'current', improvedRequestRevisionId: 'improved' }
  return { revisions, calls, plan }
}
test('three-arm report pins the same task/model, independent sessions and first result without inventing human benefit', () => {
  const f = fixture()
  f.revisions.push({ ...f.revisions.find(item => item.id === 'current-output')!, id: 'current-rerun', value: { requestRevisionId: 'current', output: 'later pass' } })
  const report = compareSkillTrials(f.revisions, f.calls, f.plan)
  expect(report.status).toBe('ready_for_independent_assessment')
  expect(report.arms[1]).toMatchObject({ firstOutputRevisionId: 'current-output', programChecks: { firstFailure: false } })
  expect(report.arms[1]!.attempts).toHaveLength(2)
  expect(report.humanMeasured).toBeNull(); expect(report.usefulnessImprovement).toBeNull(); expect(report.releaseAvailable).toBe(false)
})
test('missing or incompatible arms stay pending, while changed tasks or lineage are rejected', () => {
  const f = fixture()
  expect(compareSkillTrials(f.revisions.filter(item => item.id !== 'improved-output'), f.calls, f.plan).status).toBe('incomplete_or_incompatible')
  f.calls[2]!.model = 'changed'
  expect(compareSkillTrials(f.revisions, f.calls, f.plan).status).toBe('incomplete_or_incompatible')
  ;(f.revisions.find(item => item.id === 'improved')!.value as { input: string }).input = 'different task'
  expect(() => compareSkillTrials(f.revisions, f.calls, f.plan)).toThrow(/same task/)
  ;(f.revisions.find(item => item.id === 'improved')!.value as { input: string }).input = 'identical task'
  ;(f.revisions.find(item => item.id === 'request-new')!.value as { lineageId: string }).lineageId = 'unrelated'
  expect(() => compareSkillTrials(f.revisions, f.calls, f.plan)).toThrow(/lineage/)
})

test('identical task text cannot mask different frozen resources, permissions or task budgets', () => {
  const f = fixture()
  const request = f.revisions.find(item => item.id === 'improved')!
  Object.assign(request.value as object, { taskWorkspaceRevisionId: 'another-snapshot' })
  expect(() => compareSkillTrials(f.revisions, f.calls, f.plan)).toThrow('same frozen task workspace')
})
