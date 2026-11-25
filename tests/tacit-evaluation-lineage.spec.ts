import { expect, test } from 'vitest'
import { EvaluationLineage, evaluationExposures, evaluationIsolation, nearDuplicateTask } from '../src/tacit/evaluation/lineage.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import type { DomainRevision } from '../src/tacit/domain/contracts.ts'

const lineage = (changes: Partial<EvaluationLineage> = {}): EvaluationLineage => ({
  schema: 'deeptacit.evaluation-lineage.v1', taskId: 'original-task', origin: 'real_material_task', split: 'development',
  partitionGroup: 'same-business-round', sourceFamily: 'chat-export', businessInstance: 'round-1', period: null,
  sources: [{ sha256: domainDigest('source'), locator: 'paragraph:1' }], ...changes,
})
test('source-instance partitions block aliases across cases, but allow distinct real business instances', () => {
  const prior = [{ input: '已调试输入', lineage: lineage() }]
  const scenario = { id: 'held', input: '陌生场景', lineage: lineage({ split: 'holdout', partitionGroup: 'alias' }) }
  expect(evaluationIsolation([scenario], prior).leaks).toEqual([{ scenarioId: 'held', reason: 'source_instance_time_partition_overlap' }])
  expect(evaluationIsolation([{ ...scenario, lineage: { ...scenario.lineage, businessInstance: 'round-2' } }], prior).leaks).toEqual([])
  expect(evaluationIsolation([{ ...scenario, lineage: { ...scenario.lineage, sourceFamily: 'renamed-file' } }], prior).leaks).toHaveLength(1)
})
test('unknown identity needs disjoint source time; shared group always stays together', () => {
  const period = { from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z' }
  const prior = [{ input: '开发', lineage: lineage({ businessInstance: null, period }) }]
  const scenario = { id: 'h', input: '保留', lineage: lineage({ split: 'holdout', partitionGroup: 'new', businessInstance: null, period: null }) }
  expect(evaluationIsolation([scenario], prior).leaks).toHaveLength(1)
  scenario.lineage.period = { from: '2026-11-03T00:00:00Z', to: '2026-11-04T00:00:00Z' }
  expect(evaluationIsolation([scenario], prior).leaks).toHaveLength(0)
  scenario.lineage.partitionGroup = 'same-business-round'
  expect(evaluationIsolation([scenario], prior).leaks).toHaveLength(1)
  expect(EvaluationLineage.safeParse(lineage({ period: { from: period.to, to: period.from } })).success).toBe(false)
})
test('punctuation, casing and minor rephrasing do not create fresh holdouts; short different tasks remain distinct', () => {
  expect(nearDuplicateTask('A：等待 0.5 天。', 'a 等待0.5天')).toBe(true)
  expect(nearDuplicateTask('等待1天', '等待2天')).toBe(false)
  const original = '本次试用需要从已有原始聊天与相关材料恢复多轮更正中的隐性规则并列出相应证据以及适用条件和下一步建议，不能编造任何缺失业务事实。'
  expect(nearDuplicateTask(original, original + '谢谢')).toBe(true)
  const result = evaluationIsolation([{ id: 'new', input: original + '谢谢', lineage: lineage({ split: 'holdout' }) }], [{ input: original }])
  expect(result.reusedScenarioIds).toEqual(['new']); expect(result.leaks[0]?.reason).toBe('previously_exposed_input')
})
test('failed requests count as exposure and old records never acquire invented provenance', () => {
  const revisions = [{ kind: 'skill_trial_request', value: { input: '失败但已送达的任务' } },
    { kind: 'skill_suite', value: { cases: [{ input: '冻结', lineage: lineage() }] } },
    { kind: 'skill_check', value: { input: '原件不属于试用输入' } }] as unknown as DomainRevision[]
  const exposures = evaluationExposures(revisions)
  expect(exposures).toHaveLength(2); expect(exposures[0]!.lineage).toBeUndefined()
  expect(evaluationIsolation([{ id: 'old', input: '历史' }], exposures).tracked).toBe(false)
})
test('split checks compare same-freeze items and preserve synthetic origin explicitly', () => {
  const result = evaluationIsolation([{ id: 'dev', input: '开发输入', lineage: lineage() },
    { id: 'held', input: '不同输入', lineage: lineage({ split: 'holdout', origin: 'synthetic_boundary' }) }], [])
  expect(result.leaks).toHaveLength(1); expect(result.holdout).toBe(false)
})
