/** Offline semantic assessment of shared-runtime publications. No Agent access, execution loop or domain writes. */
import { z } from 'zod'
import { EvaluationBaselineSchema } from '../execution/evaluate.ts'
import { OutputSchema, type Material } from '../execution/types.ts'
import { safeText } from '../data-policy.ts'
import { inspectCaseCoverage, inspectPublicationLineage, type AcceptanceRecords, type LinkAccessRecord } from './acceptance.ts'
import { domainDigest } from './repository.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const name = z.string().trim().min(1).max(200)
export const evaluationScenarios = ['multi_turn', 'scope_collision', 'multimodal', 'correction', 'expert_question'] as const
const anchor = z.discriminatedUnion('kind', [
  z.object({ id: name, kind: z.literal('text'), sourceHash: digest, regionId: name, textDigest: digest }).strict(),
  z.object({ id: name, kind: z.literal('image'), sourceHash: digest }).strict(),
  z.object({ id: name, kind: z.literal('link'), sourceHash: digest, locator: name, linkDigest: digest }).strict(),
])
export const BusinessSuiteSchema = z.object({ schema: z.literal('deeptacit.business-suite.v1'), id: name, caseId: name,
  purpose: z.literal('evaluation_only'), baseline: EvaluationBaselineSchema,
  cases: z.array(z.object({ assertionId: name, scenarios: z.array(z.enum(evaluationScenarios)).min(1).max(5),
    anchors: z.array(anchor).min(1).max(30) }).strict()).min(1).max(100),
}).strict().superRefine((suite, ctx) => {
  const assertions = suite.baseline.assertions.map(item => item.id), cases = suite.cases.map(item => item.assertionId)
  if (!assertions.length || new Set(assertions).size !== assertions.length || new Set(cases).size !== cases.length
    || domainDigest([...assertions].sort()) !== domainDigest([...cases].sort()))
    ctx.addIssue({ code: 'custom', message: 'Every unique baseline assertion requires exactly one fixed case' })
  if (evaluationScenarios.some(scenario => !suite.cases.some(item => item.scenarios.includes(scenario))))
    ctx.addIssue({ code: 'custom', message: 'All five required business scenario categories must be represented' })
  const ids = suite.cases.flatMap(item => item.anchors.map(ref => ref.id))
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Reference anchor IDs must be unique across the suite' })
})
export type BusinessSuite = z.infer<typeof BusinessSuiteSchema>
/** A business reviewer may approve a copy; approval cannot drop or rewrite frozen scenarios. */
export function businessSuiteContract(input: unknown): string {
  const suite = BusinessSuiteSchema.parse(input)
  return domainDigest({ ...suite, baseline: { ...suite.baseline, status: 'candidate', reviewedBy: undefined } })
}
const groups = ['matters', 'knowledge', 'artifacts', 'questions'] as const
export const BusinessReviewSchema = z.object({ schema: z.literal('deeptacit.business-review.v1'), caseId: name,
  packetDigest: digest, suiteDigest: digest, actor: z.string().trim().max(100), at: z.string().max(100),
  identityAssurance: z.literal('local_self_attribution'),
  judgments: z.array(z.object({ assertionId: name, verdict: z.enum(['pending', 'pass', 'fail']),
    reason: z.string().trim().max(3000), evidenceIds: z.array(name).max(30),
    outputRefs: z.array(z.object({ publicationId: name, group: z.enum(groups), key: name }).strict()).max(30),
  }).strict()).max(100),
}).strict()
export type BusinessReview = z.infer<typeof BusinessReviewSchema>
export interface EvaluationContext {
  caseId: string; sourceDigest: string; stateDigest: string; records: AcceptanceRecords; links: LinkAccessRecord[]
  originals: { revisionId: string; valid: boolean }[]
}
export function currentCaseRevisions(records: AcceptanceRecords, caseId: string) {
  const current = new Map<string, AcceptanceRecords['revisions'][number]>()
  for (const revision of records.revisions.filter(item => item.caseId === caseId))
    if ((current.get(revision.objectId)?.revision ?? 0) < revision.revision) current.set(revision.objectId, revision)
  return [...current.values()].sort((a, b) => a.id.localeCompare(b.id))
}

/** Stable packet content; timestamps belong to human reviews, never to snapshot identity. */
export function prepareBusinessEvaluation(context: EvaluationContext, input: unknown) {
  const suite = BusinessSuiteSchema.parse(input)
  if (suite.caseId !== context.caseId) throw new Error('Evaluation suite belongs to another case')
  const { records, caseId } = context, current = currentCaseRevisions(records, caseId)
  const sources = current.filter(item => item.kind === 'material').map(revision => ({ revision, material: revision.value as Material,
    valid: context.originals.some(original => original.revisionId === revision.id && original.valid) }))
  const coverage = inspectCaseCoverage(records, caseId, context.links)
  const publications = current.filter(item => item.kind === 'publication' && item.origin === 'agent').map(revision => {
    const result = OutputSchema.safeParse((revision.value as { output?: unknown }).output)
    return { id: revision.id, revision: revision.revision, digest: revision.digest, inputSnapshot: revision.inputSnapshot,
      output: result.success ? result.data : null, lineage: inspectPublicationLineage(records, caseId, revision.id) }
  })
  const assertions = suite.baseline.assertions.map(assertion => {
    const fixed = suite.cases.find(item => item.assertionId === assertion.id)!
    const anchors = fixed.anchors.map(ref => {
      const source = sources.find(item => item.material.hash === ref.sourceHash && !item.material.supersededBy?.length)
      const material = source?.material, region = ref.kind === 'text' ? material?.regions.find(item => item.id === ref.regionId) : undefined
      const link = ref.kind === 'link' ? material?.links.find(item => item.locator === ref.locator && domainDigest(item.url) === ref.linkDigest) : undefined
      const matched = !!source && source.valid && (ref.kind === 'text' ? !!region && domainDigest(region.text) === ref.textDigest
        : ref.kind === 'image' ? /^(png|jpg|jpeg|webp|tiff|tif|bmp|gif)$/.test(material!.kind) : !!link)
      return { ...ref, matched, sourceId: material?.id, materialRevisionId: source?.revision.id,
        title: material?.title, locator: region?.locator ?? (ref.kind === 'link' ? ref.locator : ref.kind === 'image' ? 'image' : undefined),
        ...(region ? { text: safeText(region.text) } : {}),
        ...(source ? { original: '/tacit/api/material?' + new URLSearchParams({ case: caseId, revision: source.revision.id }) } : {}),
        ...(ref.kind === 'image' ? { imageRoles: coverage.materials.find(item => item.sourceId === material?.id)?.imageRoles ?? [] } : {}),
        ...(ref.kind === 'link' && link && material ? { access: coverage.links.find(item => item.id === 'link:' + domainDigest([material.id, material.hash, link.url, link.locator])) } : {}),
      }
    })
    return { ...assertion, scenarios: fixed.scenarios, anchors }
  })
  const body = { schema: 'deeptacit.business-packet.v1' as const, caseId, suiteId: suite.id, suiteDigest: domainDigest(suite),
    sourceDigest: context.sourceDigest, stateDigest: context.stateDigest, baseline: suite.baseline.status,
    publications, assertions, coverage,
    sources: sources.map(({ revision, material, valid }) => ({ id: material.id, revisionId: revision.id, hash: material.hash,
      kind: material.kind, title: material.title, coverage: material.coverage, originalValid: valid })),
    invalidations: records.invalidations.filter(item => records.revisions.some(revision => revision.caseId === caseId && revision.id === item.revision_id))
      .map(item => item.revision_id).sort(),
  }
  return { ...body, digest: domainDigest(body) }
}
export type BusinessPacket = ReturnType<typeof prepareBusinessEvaluation>
export function businessReviewTemplate(packet: BusinessPacket): BusinessReview {
  return { schema: 'deeptacit.business-review.v1', caseId: packet.caseId, packetDigest: packet.digest, suiteDigest: packet.suiteDigest,
    actor: '', at: '', identityAssurance: 'local_self_attribution', judgments: packet.assertions.map(item => ({
      assertionId: item.id, verdict: 'pending', reason: '', evidenceIds: [], outputRefs: [],
    })) }
}

/** Rebuilt packets are the authority; a caller-supplied report's `passed` flag is never used. */
export function assessBusinessEvaluation(packet: BusinessPacket, suiteInput: unknown, reviewInput: unknown) {
  const problems: string[] = [], suite = BusinessSuiteSchema.parse(suiteInput)
  const parsed = BusinessReviewSchema.safeParse(reviewInput)
  const review = parsed.success ? parsed.data : undefined
  if (suite.caseId !== packet.caseId || domainDigest(suite) !== packet.suiteDigest) problems.push('Evaluation suite does not match the current packet')
  if (!review) problems.push('Business review is missing or invalid')
  else {
    if (review.caseId !== packet.caseId || review.packetDigest !== packet.digest || review.suiteDigest !== packet.suiteDigest)
      problems.push('Business review is stale or belongs to another case/suite')
    const ids = review.judgments.map(item => item.assertionId)
    if (new Set(ids).size !== ids.length || domainDigest([...ids].sort()) !== domainDigest(packet.assertions.map(item => item.id).sort()))
      problems.push('Every assertion requires exactly one human judgment; duplicates and unknown IDs are refused')
    if (review.judgments.some(item => item.verdict !== 'pending') && (!review.actor || !Number.isFinite(Date.parse(review.at))))
      problems.push('Completed judgments require an attributed human reviewer and time')
  }
  if (suite.baseline.status !== 'business_reviewed') problems.push('Reference baseline requires business review')
  if (!packet.publications.length) problems.push('No current Agent publication to evaluate')
  for (const publication of packet.publications) {
    if (!publication.output || !publication.lineage.passed) problems.push('Publication has not passed real shared-runtime lineage: ' + publication.id)
  }
  const outputs = packet.publications.flatMap(item => item.output ? [item.output] : [])
  if (groups.some(group => !outputs.some(output => output[group].length))
    || !outputs.some(output => groups.some(group => output[group].some(item => item.citations.length))))
    problems.push('The selected publications do not contain the five business output groups with evidence')
  const assertions = packet.assertions.map(assertion => {
    const judgment = review?.judgments.find(item => item.assertionId === assertion.id)
    const issues: string[] = []
    if (assertion.anchors.some(ref => !ref.matched)) issues.push('Fixed original/reference anchor is missing or changed')
    if (judgment && judgment.verdict !== 'pending') {
      if (!judgment.reason) issues.push('A semantic reason is required')
      if (new Set(judgment.evidenceIds).size !== judgment.evidenceIds.length
        || judgment.evidenceIds.some(id => !assertion.anchors.some(anchor => anchor.id === id && anchor.matched)))
        issues.push('Judgment references duplicate or unresolved evidence')
      if (judgment.verdict === 'pass' && assertion.anchors.some(anchor => !judgment.evidenceIds.includes(anchor.id)))
        issues.push('A pass requires review of every fixed evidence anchor')
      const refs = judgment.outputRefs
      if (judgment.verdict === 'pass' && !refs.length) issues.push('A pass requires specific publication output references')
      if (new Set(refs.map(ref => domainDigest(ref))).size !== refs.length || refs.some(ref => !packet.publications.some(publication => publication.id === ref.publicationId
        && publication.output?.[ref.group].some(item => item.key === ref.key)))) issues.push('Judgment references unknown or duplicate output items')
    }
    return { id: assertion.id, scenarios: assertion.scenarios, verdict: judgment?.verdict ?? 'pending', issues }
  })
  for (const assertion of assertions) for (const issue of assertion.issues) problems.push(assertion.id + ': ' + issue)
  const failed = assertions.filter(item => item.verdict === 'fail').length, pending = assertions.filter(item => item.verdict === 'pending').length
  const passed = !problems.length && !failed && !pending
  return { schema: 'deeptacit.business-assessment.v1', caseId: packet.caseId, suiteDigest: packet.suiteDigest,
    packetDigest: packet.digest, sourceDigest: packet.sourceDigest, stateDigest: packet.stateDigest,
    passed, status: problems.length ? 'blocked' : failed ? 'failed' : pending ? 'pending' : 'passed', problems, assertions,
    counts: { passed: assertions.filter(item => item.verdict === 'pass').length, failed, pending },
    actor: review?.actor, at: review?.at, identityAssurance: 'local_self_attribution',
    note: '人工署名语义评判，不是密码学身份证明，不代写专家确认，也不表示线上业务回归已执行。' }
}

/** Human-readable comparison beside review.json. All content is text, not executable HTML. */
export function businessEvaluationMarkdown(packet: BusinessPacket): string {
  const lines = ['# DeepTacit 业务评测包', '', '仅用于离线验收；参考答案不得作为调查材料导入。', '',
    '案件：' + packet.caseId, '成果修订：' + (packet.publications.map(item => item.id).join('、') || '尚无'),
    '快照摘要：' + packet.digest, '基准状态：' + packet.baseline, '',
    '填写 review.json 的人工判断、原因、evidenceIds 和 outputRefs；不要修改快照摘要。所有断言均须评判，不用关键词命中代替语义核读。', '']
  for (const assertion of packet.assertions) {
    lines.push('## ' + assertion.id, '', assertion.description, '', '不可接受：' + (assertion.unacceptable ?? ''),
      '应核对：' + (assertion.expectedEvidence ?? ''), '')
    for (const ref of assertion.anchors) lines.push('- ' + ref.id + ' · ' + ref.kind + ' · ' + (ref.title ?? ref.sourceHash)
      + ' · ' + (ref.locator ?? '') + ' · ' + (ref.matched ? '原件匹配' : '缺失/已变化'),
    ...(ref.kind === 'text' && typeof ref.text === 'string' ? ['', '```text', ref.text.replaceAll('```', '｀｀｀'), '```'] : []))
    lines.push('')
  }
  lines.push('## 当前成果', '')
  for (const publication of packet.publications) {
    lines.push('### ' + publication.id, '', '链路核验：' + (publication.lineage.passed ? '通过' : publication.lineage.problems.join('；')), '')
    if (publication.output) for (const group of groups) for (const item of publication.output[group])
      lines.push('#### ' + group + ' / ' + item.key, '', '```json', JSON.stringify(item, null, 2).replaceAll('```', '｀｀｀'), '```', '')
  }
  lines.push('## 读取覆盖', '', JSON.stringify(packet.coverage.summary), '', '当前缺口：' + packet.coverage.requiredGapIds.length, '')
  return lines.join('\n')
}
