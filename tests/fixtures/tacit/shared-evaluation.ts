/** Synthetic business-review data. Never an acceptance record for the actual IC case. */
import type { BusinessSuite, BusinessReview, BusinessPacket } from '../../../src/tacit/domain/evaluation.ts'
import { evaluationScenarios, businessReviewTemplate } from '../../../src/tacit/domain/evaluation.ts'
import type { AcceptanceRecords } from '../../../src/tacit/domain/acceptance.ts'
import type { Material, Output } from '../../../src/tacit/execution/types.ts'
import { domainDigest } from '../../../src/tacit/domain/repository.ts'
import { claimTargets } from '../../../src/tacit/domain/publication.ts'
import { fixture, time } from './shared-acceptance.ts'

export function businessFixture(): AcceptanceRecords {
  const records = fixture(), output = (records.revisions[1]!.value as { output: Output }).output
  const citations = output.matters[0]!.citations
  output.knowledge.push({ key: 'feeding-rule', title: '投料条件', statement: '投料需工艺单', kind: 'rule',
    scope: { process: '合成生产', product: '', stage: '', batch: '', sopVersion: '', node: '' }, citations,
    counterEvidence: [], uncertainty: '适用范围待专家核实', relation: 'new', relatedKey: '', verification: 'candidate' })
  output.artifacts.push({ key: 'feeding-contract', title: '投料契约', kind: 'node_contract', content: '输入：工艺单；执行：核实后投料。',
    findingKeys: ['feeding-rule'], citations, status: 'draft', execution: 'not_run' })
  output.questions.push({ key: 'version', question: '如何识别工艺单版本？', reason: '原文未定义版本识别', findingKeys: ['feeding-rule'], citations })
  ;(records.revisions[2]!.value as { checks: unknown }).checks = claimTargets(output)
    .map(target => ({ ...target, verdict: 'supported', reasoning: '合成核验记录', citations }))
  ;(records.revisions[3]!.value as { output: Output; evidenceDigest: string }).output = output
  ;(records.revisions[3]!.value as { evidenceDigest: string }).evidenceDigest = domainDigest(records.revisions[1]!.value)
  for (const revision of records.revisions.slice(1)) revision.digest = domainDigest([revision.kind, revision.inputSnapshot, revision.value])
  return records
}
export function businessSuite(records = businessFixture()): BusinessSuite {
  const source = records.revisions[0]!.value as Material
  return { schema: 'deeptacit.business-suite.v1', id: 'synthetic-v1', caseId: 'pilot', purpose: 'evaluation_only',
    baseline: { status: 'business_reviewed', reviewedBy: 'synthetic-human', assertions: evaluationScenarios.map(id => ({ id,
      description: '合成语义核对：' + id, dimension: 'evidence', terms: [] })) },
    cases: evaluationScenarios.map(id => ({ assertionId: id, scenarios: [id], anchors: [{ id: id + '-original', kind: 'text',
      sourceHash: source.hash, regionId: 'region', textDigest: domainDigest(source.regions[0]!.text) }] })) }
}
export function completeBusinessReview(packet: BusinessPacket): BusinessReview {
  const review = businessReviewTemplate(packet)
  review.actor = 'synthetic-human'; review.at = time(11)
  review.judgments.forEach(item => {
    item.verdict = 'pass'; item.reason = '合成人工核读；不代表真实业务验收'
    item.evidenceIds = packet.assertions.find(assertion => assertion.id === item.assertionId)!.anchors.map(ref => ref.id)
    item.outputRefs = [{ publicationId: 'published-rev1', group: 'matters', key: 'feeding' }]
  })
  return review
}
