import { expect, test } from 'vitest'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { prepareDiscovery, assessmentFixture } from './fixtures/tacit/discovery.ts'
import { delegationContext } from '../src/tacit/domain/delegation.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { procedureDigest, procedureReviewTargets } from '../src/tacit/skills/procedure.ts'
import type { SkillCandidate } from '../src/tacit/skills/contracts.ts'
import { outbound } from '../src/tacit/data-policy.ts'
import { delegationSkillProgress } from '../src/tacit/domain/delegation-skill-progress.ts'

test('continuation exposes eligible siblings of a blocked capability; diagnostic completion never consumes their trial or leaks its output', async () => {
  // Synthetic protocol test; the network marker exercises admission, not real business validation.
  const f = skillFixture({ modern: true })
  try {
    prepareDiscovery(f)
    f.spec.steps.push({ ...f.spec.steps[0]!, id: 'blocked' })
    f.spec.procedure!.flows.push({ ...structuredClone(f.spec.procedure!.flows[0]!), id: 'blocked' })
    const message = f.commands.delegate({ key: 'goal', caseId: 'case', expectedRevision: 1, message: '生成生产 Skill', actor: 'human' })
    const eventId = 'evt-' + domainDigest([message.id, 'delegation.submitted'])
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const check = f.write('partial-check', 'skill_check', { candidateRevisionId: candidate.id,
      bundleDigest: (candidate.value as SkillCandidate).bundleDigest, status: 'needs_evidence', modelTransport: 'network',
      checks: [{ ruleId: f.spec.rules[0]!.id, verdict: 'supported', scopeSupported: true, exceptionsSupported: true, gaps: [], citations: [],
        reasoningAssessments: [{ knowledgeRevisionId: f.input.knowledgeRevisionIds[0], assessment: assessmentFixture() }] }],
      procedureDigest: procedureDigest(f.spec.procedure!), procedureChecks: procedureReviewTargets(f.spec.procedure!).map(target => ({
        targetId: target.id, verdict: target.flowId === 'check' ? 'supported' : 'insufficient', citations: [] })) })
    const diagnostic = f.commands.requestSkillTrial({ key: 'diagnostic', caseId: 'case', actor: 'human', candidateRevisionId: candidate.id,
      expectedDigest: candidate.digest, mode: 'loaded', purpose: 'diagnostic', capabilityKeys: ['blocked'], input: '合成诊断任务',
      gapHandling: { schema: 'deeptacit.trial-gap-handling.v1', gaps: [{ id: 'later-fact', missing: '待授权消息补齐实例条件', impact: '只影响blocked路径',
        blocking: true, capabilityKeys: ['blocked'], inputKeys: ['condition'], resolution: 'simulated',
        simulation: { material: 'PRIVATE-SIMULATION-CONTENT', basis: 'PRIVATE-CONSTRUCTION-NOTES', assumptions: ['仍未知'] },
        realEvidenceNeeded: '本次条件的原始消息及适用版本' }] } })
    f.write('diagnostic-result', 'skill_trial', { candidateRevisionId: candidate.id, bundleDigest: (candidate.value as SkillCandidate).bundleDigest,
      requestRevisionId: diagnostic.id, status: 'unassessed', output: 'PRIVATE CONSUMER OUTPUT',
      programChecks: { procedureWaitQuestion: false, procedurePath: true, 'PRIVATE-UNRECOGNIZED-CHECK': false },
      response: { final: 'HIDDEN ANSWER', procedureTrace: { flowId: 'blocked', pathId: f.spec.procedure!.flows[1]!.paths[0]!.id } } })
    let context = delegationContext(f.repository, eventId)
    expect(context.delivery.stage).toBe('check')
    expect(context.skillProgress[0]).toMatchObject({ candidateRevisionId: candidate.id, expectedDigest: candidate.digest, checkRevisionId: check.id,
      untriedRestrictedCapabilityKeys: ['check'], capabilities: [{ key: 'check', restrictedTrial: true }, { key: 'blocked', restrictedTrial: false }],
      trials: [{ requestRevisionId: diagnostic.id, purpose: 'diagnostic', status: 'unassessed' }] })
    expect(JSON.stringify(context.skillProgress)).not.toMatch(/PRIVATE CONSUMER OUTPUT|HIDDEN ANSWER|PRIVATE-SIMULATION-CONTENT|PRIVATE-CONSTRUCTION-NOTES/)
    expect(context.skillProgress[0]!.trials[0]).toMatchObject({ inputBasis: 'contains_simulation',
      gapFollowups: [{ id: 'later-fact', missing: '待授权消息补齐实例条件', realEvidenceNeeded: '本次条件的原始消息及适用版本' }] })
    expect(context.skillProgress[0]!.trials[0]).toMatchObject({ repairReview: {
      basis: 'engineering_diagnosis_not_business_truth', failedChecks: ['procedureWaitQuestion'],
      nextAction: 'review_task_boundary_before_requesting_input', targets: { flowIds: ['blocked'] },
    } })
    expect(JSON.stringify(context.skillProgress)).not.toContain('PRIVATE-UNRECOGNIZED-CHECK')
    const handoff = { content: JSON.stringify({ skillProgress: context.skillProgress }) }
    expect(outbound(handoff).value).toEqual(handoff)
    // Frozen diagnostics must not teach the coordinator/author even structural
    // failure metadata. These injected records exercise isolation, not business truth.
    const holdout = f.write('holdout-request', 'skill_trial_request', { ...diagnostic.value as object,
      evaluation: { suiteRevisionId: 'hidden-suite', scenarioId: 'hidden-scenario', repetition: 1 } })
    f.write('holdout-result', 'skill_trial', { candidateRevisionId: candidate.id, bundleDigest: (candidate.value as SkillCandidate).bundleDigest,
      requestRevisionId: holdout.id, status: 'unassessed', programChecks: { procedureWaitQuestion: false },
      response: { procedureTrace: { flowId: 'blocked', pathId: f.spec.procedure!.flows[1]!.paths[0]!.id } } })
    context = delegationContext(f.repository, eventId)
    expect(context.skillProgress[0]!.trials.at(-1)).not.toHaveProperty('repairReview')
    expect(context.skillProgress[0]!.trials.at(-1)).not.toHaveProperty('gapFollowups')
    // A request counts as attempted even if no result arrives. Continue must not
    // replace its failed/unknown Session with another consumer.
    f.commands.requestSkillTrial({ key: 'restricted', caseId: 'case', actor: 'human', candidateRevisionId: candidate.id,
      expectedDigest: candidate.digest, mode: 'loaded', purpose: 'restricted', capabilityKeys: ['check'], input: '另一合成任务' })
    context = delegationContext(f.repository, eventId)
    expect(context.skillProgress[0]!.untriedRestrictedCapabilityKeys).toEqual([])
    expect(context.skillProgress[0]!.trials.at(-1)).toMatchObject({ purpose: 'restricted', status: 'requested' })
    f.write('source', 'material', { ...f.source.value as object, hash: 'changed' })
    expect(delegationContext(f.repository, eventId).skillProgress[0]).toMatchObject({ current: false, untriedRestrictedCapabilityKeys: [] })
    const correction = f.commands.delegate({ key: 'correction', caseId: 'case', expectedRevision: 2, message: '改为研究销售 Skill', actor: 'human' })
    expect(delegationContext(f.repository, 'evt-' + domainDigest([correction.id, 'delegation.submitted'])).skillProgress).toEqual([])
  } finally { f.close() }
})

test('one explicit output-protocol repair preserves the exact non-frozen failed trial, input and scope', async () => {
  const f = skillFixture({ modern: true })
  try {
    prepareDiscovery(f)
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const raw = { key: 'first', caseId: 'case', actor: 'human', candidateRevisionId: candidate.id,
      expectedDigest: candidate.digest, mode: 'loaded' as const, purpose: 'diagnostic' as const, capabilityKeys: ['check'], input: '合成任务：只交辅助结果' }
    const first = f.commands.requestSkillTrial(raw)
    const { consumerProtocol: _, ...legacy } = first.value as { consumerProtocol: string }
    const original = f.write('legacy-request', 'skill_trial_request', legacy)
    const failedValue = { candidateRevisionId: candidate.id, bundleDigest: (candidate.value as SkillCandidate).bundleDigest,
      requestRevisionId: original.id, status: 'unassessed', output: 'PRIVATE ACTUAL OUTPUT',
      programChecks: { noBusinessActions: true, procedureVersion: true, procedurePath: true, procedureObservations: true, procedureWaitQuestion: true, procedureCompletion: false },
      response: { resultFields: [{ key: 'detail', value: 'PRIVATE DETAIL' }], procedureTrace: { flowId: 'check', pathId: 'supported', completionIds: ['reported'] } } }
    const failed = f.write('legacy-failure', 'skill_trial', failedValue)
    const progress = () => delegationSkillProgress(f.repository, 'case', [candidate], f.repository.revisions('case'))[0]!
    const review = () => progress().trials.find(trial => trial.resultRevisionId === failed.id)!.repairReview!
    expect(review()).toMatchObject({ nextAction: 'request_one_output_protocol_repair', missingOutputKeys: ['result'],
      requiredConsumerProtocol: 'deeptacit.consumer-output-contract.v1' })
    const hint = { content: JSON.stringify(review()) }
    expect(outbound(hint).value).toEqual(hint)
    expect(JSON.stringify(progress())).not.toMatch(/PRIVATE ACTUAL OUTPUT|PRIVATE DETAIL/)
    const before = JSON.stringify(f.repository.revision(failed.id))
    const command = { ...raw, key: 'repair', outputProtocolRepairOf: failed.id }
    expect(() => f.commands.requestSkillTrial({ ...command, key: 'changed', input: '改变输入' })).toThrow(/exact non-frozen legacy/)
    const frozen = f.write('frozen-request', 'skill_trial_request', { ...legacy, evaluation: { suiteRevisionId: 'holdout', scenarioId: 'hidden', repetition: 1 } })
    const hidden = f.write('frozen-result', 'skill_trial', { ...failedValue, requestRevisionId: frozen.id })
    expect(() => f.commands.requestSkillTrial({ ...command, key: 'frozen', outputProtocolRepairOf: hidden.id })).toThrow(/exact non-frozen legacy/)
    const alreadyExplicit = f.write('current-result', 'skill_trial', { ...failedValue, requestRevisionId: first.id })
    expect(() => f.commands.requestSkillTrial({ ...command, key: 'new-protocol', outputProtocolRepairOf: alreadyExplicit.id })).toThrow(/exact non-frozen legacy/)
    expect(() => f.commands.requestSkillTrial({ ...command, key: 'unknown', outputProtocolRepairOf: original.id })).toThrow(/exact non-frozen legacy/)
    const duplicateRequest = f.write('duplicate-request', 'skill_trial_request', legacy)
    const duplicate = f.write('duplicate-fields', 'skill_trial', { ...failedValue, requestRevisionId: duplicateRequest.id, response: { ...failedValue.response,
      resultFields: [{ key: 'detail', value: 'first' }, { key: 'detail', value: 'second' }] } })
    expect(() => f.commands.requestSkillTrial({ ...command, key: 'duplicate', outputProtocolRepairOf: duplicate.id })).toThrow(/exact non-frozen legacy/)
    const repaired = f.commands.requestSkillTrial(command)
    expect(repaired.value).toMatchObject({ consumerProtocol: 'deeptacit.consumer-output-contract.v1', outputProtocolRepairOf: failed.id,
      candidateRevisionId: candidate.id, input: raw.input, eligibility: { purpose: 'diagnostic', capabilityKeys: ['check'] } })
    expect(() => f.commands.requestSkillTrial({ ...command, key: 'repeat' })).toThrow(/already requested/)
    expect(review()).toMatchObject({ nextAction: 'continue_existing_output_protocol_repair', repairRequestRevisionId: repaired.id })
    expect(JSON.stringify(f.repository.revision(failed.id))).toBe(before)
  } finally { f.close() }
})
