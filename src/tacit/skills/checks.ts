import { ReasoningAssessment, assertReasoningSupported, discoveryCitations, assessmentCitations } from '../domain/discovery.ts'
/** Independent rule reviews are domain artifacts dispatched by the original Engine. */
import { z } from 'zod'
import { safeText } from '../data-policy.ts'
import { domainDigest, type DomainRepository } from '../domain/repository.ts'
import type { DomainToolContext } from '../domain/contracts.ts'
import type { Material, Finding } from '../execution/types.ts'
import { BudgetLedger, realModelCall } from '../domain/budget.ts'
import { currentSkillCandidate } from './trials.ts'
import { readSkillBundle } from './service.ts'
import { requireReviewContext, skillReviewDeliveries } from './review-delivery.ts'
import { caseImageReads, imageCallMatches } from '../domain/image-delivery.ts'
import { SkillCitation, SkillSpecSchema, type SkillCandidate } from './contracts.ts'
import { procedureDigest, procedureReviewTargets } from './procedure.ts'
import { EngineeringMethodCitation, assertEngineeringMethodCitation } from './methods.ts'

const id = z.string().trim().min(1).max(200), text = z.string().trim().min(1).max(4000).refine(value => safeText(value) === value, 'Sensitive review text')
export const SkillCheckCommand = z.object({ key: id, caseId: id, candidateRevisionId: id,
  expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), actor: id }).strict()
export const SkillCheckSubmission = z.object({ key: id, checks: z.array(z.object({ ruleId: id,
  verdict: z.enum(['supported', 'contradicted', 'insufficient']), scopeSupported: z.boolean(), exceptionsSupported: z.boolean(),
  rationale: text, citations: z.array(SkillCitation).max(40), gaps: z.array(text).max(30)
    .describe('Unresolved issues preventing support of this exact rule. Preserve unrelated capability gaps in scoped gapChecks and limitations in rationale/scopeRationale; do not erase a real core uncertainty to obtain support.'),
  reasoningAssessments: z.array(z.object({ knowledgeRevisionId: id, assessment: ReasoningAssessment }).strict()).max(20).optional(),
}).strict()).min(1).max(100),
  gapChecks: z.array(z.object({ questionId: id, verdict: z.enum(['supported', 'contradicted', 'insufficient']),
    meaningEstablished: z.boolean().describe('Whether the underlying rule meaning is established, not merely whether freezing this capability is sensible.'),
    boundarySafe: z.boolean(), localitySupported: z.boolean(), rationale: text, citations: z.array(SkillCitation).max(40) }).strict()).max(100).optional()
    .describe('supported requires established meaning AND safe boundaries AND supported locality. Unknown core meaning remains insufficient even if safely frozen; boundarySafe/localitySupported can independently stay true so unrelated capabilities remain usable.'),
  procedureDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  procedureChecks: z.array(z.object({ targetId: id, verdict: z.enum(['supported', 'contradicted', 'insufficient']),
    rationale: text, citations: z.array(SkillCitation).max(40),
    methodCitations: z.array(EngineeringMethodCitation).max(20).optional(), gaps: z.array(text).max(30)
      .describe('Unresolved issues preventing support of this exact element. Preserve other capability limits in scoped gapChecks/rationale, without hiding any uncertainty affecting this element.') }).strict()).max(20000).optional(),
}).strict().superRefine((result, ctx) => {
  // Report every inconsistent gap in one response. A later unrelated supported
  // gap must not make the checker think its truthful negative verdict was refused.
  for (const [index, gap] of (result.gapChecks ?? []).entries()) {
    const missing = (['meaningEstablished', 'boundarySafe', 'localitySupported'] as const).filter(field => !gap[field])
    if (gap.verdict === 'supported' && (missing.length || !gap.citations.length))
      ctx.addIssue({ code: 'custom', path: ['gapChecks', index, 'verdict'], message: 'Supported gap ' + gap.questionId
        + ' requires ' + [...missing, ...!gap.citations.length ? ['citations'] : []].join(', ')
        + '. Preserve unknown core meaning as insufficient/contradicted; safe freezing and locality remain separate flags.' })
  }
})

/** Operator or delegated-coordinator request for one exact version; independent evidence requirements stay unchanged. */
export function requestSkillCheck(repository: DomainRepository, stateDir: string, raw: unknown, origin: 'user' | 'agent' = 'user') {
  const input = SkillCheckCommand.parse(raw)
  repository.assertWritable()
  return repository.toolWrite(input.caseId, 'skill-check-request:' + input.key, input, () => {
    const { candidate, source } = currentSkillCandidate(repository, input.caseId, input.candidateRevisionId)
    if (candidate.digest !== input.expectedDigest) throw new Error('Skill candidate digest changed')
    readSkillBundle(repository, stateDir, input.caseId, candidate.id)
    const parent = repository.mandate((repository.latest(input.caseId, input.caseId)?.value as { mandateId?: string })?.mandateId ?? '')
    if (!parent?.active) throw new Error('Rule checking requires current case authorization')
    // Operator requests and the autonomous coordinator can observe the same new
    // candidate concurrently. Reuse the exact review; never reset a failed or
    // unknown checker by choosing another coordinator key.
    if (origin === 'agent') {
      const existing = repository.revisions(input.caseId).find(item => item.kind === 'skill_check_request'
        && (item.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id
        && (item.value as { bundleDigest?: string }).bundleDigest === (candidate.value as SkillCandidate).bundleDigest)
      if (existing) return existing
    }
    const mandateId = 'skill-check-mandate-' + domainDigest([input.caseId, input.key])
    repository.authorize({ id: mandateId, parentId: parent.id, caseId: input.caseId, sourceIds: source.request.sourceIds,
      operations: ['read', 'check_skill'], objective: '独立核读指定技能规则的原件、范围、例外与反证，不发布或代签专家',
      budgetId: parent.budgetId, actor: input.actor, active: true })
    return repository.write({ key: 'skill-check-request:' + input.key, caseId: input.caseId,
      objectId: 'skill-check-request-' + domainDigest([input.caseId, input.key]), kind: 'skill_check_request', expectedRevision: 0,
      inputSnapshot: candidate.digest, actor: input.actor, origin, value: { candidateRevisionId: candidate.id,
        bundleDigest: (candidate.value as SkillCandidate).bundleDigest, sourceIds: source.request.sourceIds },
      event: { kind: 'skill.check_requested', mandateId, source: origin, actor: input.actor, summary: '请求独立核验确切技能规则、适用范围与例外。' } })
  })
}

export function skillCheckInput(repository: DomainRepository, stateDir: string, requestId: string, mandateId: string) {
  const revision = repository.revision(requestId), mandate = repository.mandate(mandateId)
  if (revision?.kind !== 'skill_check_request' || !mandate?.active || revision.caseId !== mandate.caseId || !mandate.operations.includes('check_skill')
    || repository.event('evt-' + domainDigest([requestId, 'skill.check_requested']))?.mandateId !== mandateId) throw new Error('Invalid rule check authorization')
  const request = revision.value as { candidateRevisionId: string; bundleDigest: string; sourceIds: string[] }
  const input = currentSkillCandidate(repository, revision.caseId, request.candidateRevisionId)
  const bundle = readSkillBundle(repository, stateDir, revision.caseId, input.candidate.id)
  if (request.bundleDigest !== input.value.bundleDigest) throw new Error('Rule check version mismatch')
  const spec = SkillSpecSchema.parse((repository.revision(input.value.specRevisionId)?.value as { spec: unknown })?.spec)
  return { revision, request, ...input, bundle, spec }
}

/** Verifiers must own exact page/image receipts; an author's reads cannot satisfy this. */
export function assertSkillEvidenceRead(repository: DomainRepository, binding: DomainToolContext, citation: z.infer<typeof SkillCitation>, historical = false) {
  createSkillEvidenceReader(repository, binding)(citation, historical)
}
/** Reuse successful checks only inside one synchronous submission/transaction.
 * No cache survives a new submission, changed authorization or new model receipt.
 * Historical/current access and exact quotes remain separate validation keys.
 */
export function createSkillEvidenceReader(repository: DomainRepository, binding: DomainToolContext) {
  const checked = new Set<string>()
  let snapshot: ReturnType<typeof skillReviewDeliveries> | undefined
  const deliveries = () => snapshot ??= skillReviewDeliveries(repository, binding)
  return (citation: z.infer<typeof SkillCitation>, historical = false) => {
    const key = domainDigest([citation, historical])
    if (checked.has(key)) return
    const revision = repository.revision(citation.materialRevisionId), source = revision?.value as Material | undefined
    const region = source?.regions?.find(item => item.id === citation.regionId)
    if (revision?.kind !== 'material' || revision.caseId !== binding.caseId || !historical && (source?.historical || repository.latest(binding.caseId, revision.objectId)?.id !== revision.id)
      || !region || !region.text.includes(citation.quote) || citation.quote.includes('敏感信息已遮蔽')
      || !repository.sourceAllowed(binding.mandateId, revision.objectId, new Set(), binding.sourceIds)) throw new Error('Rule check citation is not current authorized evidence')
    for (let offset = 0; offset < Math.max(1, region.text.length); offset += 8000) {
      const locator = region.text.length <= 8000 ? region.locator : region.locator + ':' + offset
      if (!repository.hasRead(binding, source!.id, locator, domainDigest(region.text.slice(offset, offset + 8000))))
        throw new Error('Independently read every evidence page in the checker Session')
      if (!deliveries().some(item => item.kind === 'evidence' && item.materialRevisionId === revision.id && item.sourceId === source!.id && item.regionId === region.id && item.offset === offset && item.callState === 'settled'))
        throw new Error('Independent evidence page has not reached a successful model request')
    }
    if (region.method === 'vision_model' || /^(png|jpe?g|webp|tiff?|bmp|gif)$/.test(source!.kind)) {
      const images = region.method === 'vision_model' ? source!.parents.map(parent => repository.latest(binding.caseId, parent.sourceId)?.value as Material) : [source!]
      if (!images.length || images.some(image => !image || !repository.sourceAllowed(binding.mandateId, image.id, new Set(), binding.sourceIds)
        || !repository.hasRead(binding, image.id, 'image', image.hash)
        || !new BudgetLedger(repository.store).calls(binding.caseId).some(call => call.sessionId === binding.sessionId && call.state === 'settled' && !call.completionStatus
          && imageCallMatches(call, image, caseImageReads(repository, binding.caseId), binding.inputSnapshot)))) throw new Error('Independently read original rule images')
    }
    checked.add(key)
  }
}

export function settledSkillCalls(repository: DomainRepository, binding: DomainToolContext) {
  const calls = new BudgetLedger(repository.store).calls(binding.caseId).filter(call => call.sessionId === binding.sessionId
    && call.ticketId === binding.ticketId && call.state === 'settled' && !call.completionStatus)
  if (!calls.length) throw new Error('An independently attributed successful model call is required')
  return { modelCallIds: calls.map(call => call.callId), modelTransport: calls.every(realModelCall) ? 'network' : 'injected_or_unknown' }
}

export function submitSkillCheck(repository: DomainRepository, stateDir: string, context: DomainToolContext, raw: unknown, checkpointRevisionId?: string) {
  const result = SkillCheckSubmission.parse(raw), binding = repository.context(context.sessionId, result.key, 'check_skill')
  return repository.toolWrite(binding.caseId, 'skill-check:' + result.key, { result, sessionId: binding.sessionId, requestId: binding.skillReviewRequestRevisionId,
    ...(checkpointRevisionId ? { checkpointRevisionId } : {}) }, () => {
    const input = skillCheckInput(repository, stateDir, binding.skillReviewRequestRevisionId ?? '', binding.mandateId)
    if (input.candidate.actor === binding.sessionId) throw new Error('Rule checks require an independent Session')
    if (checkpointRevisionId) {
      const checkpoint = repository.revision(checkpointRevisionId)
      const value = checkpoint?.value as { requestRevisionId?: string; candidateRevisionId?: string; checks?: unknown; gapChecks?: unknown; procedureChecks?: unknown } | undefined
      if (checkpoint?.kind !== 'skill_check_draft' || checkpoint.actor !== binding.sessionId || checkpoint.caseId !== binding.caseId
        || value?.requestRevisionId !== input.revision.id || value.candidateRevisionId !== input.candidate.id
        || domainDigest(value.checks) !== domainDigest(result.checks)
        || domainDigest(value.gapChecks ?? []) !== domainDigest(result.gapChecks ?? [])
        || domainDigest(value.procedureChecks ?? []) !== domainDigest(result.procedureChecks ?? [])) throw new Error('Checkpoint does not match the exact submitted review')
    }
    requireReviewContext(repository, binding)
    const assertEvidenceRead = createSkillEvidenceReader(repository, binding)
    const ruleIds = new Set(result.checks.map(check => check.ruleId))
    if (ruleIds.size !== result.checks.length || ruleIds.size !== input.spec.rules.length || input.spec.rules.some(rule => !ruleIds.has(rule.id)))
      throw new Error('Check every exact rule once, without missing or extra rules')
    const reasoningEvidence = new Map<string, z.infer<typeof SkillCitation>>()
    // Keep support local to each rule. A procedure may use an independently read
    // argument, but cannot borrow unrelated evidence from another rule.
    const ruleEvidence = new Map<string, z.infer<typeof SkillCitation>[]>()
    for (const rule of input.spec.rules) {
      // Both proposed support and known counter-evidence must be read, even for a negative verdict.
      rule.citations.forEach(citation => assertEvidenceRead(citation))
      for (const id of rule.knowledgeRevisionIds) {
        const finding = repository.revision(id)?.value as Finding
        for (const citation of finding.counterEvidence) {
          const material = input.source.dependencies.find(item => item.objectId === citation.sourceId && item.kind === 'material')
          if (!material) throw new Error('Counter evidence is missing from the pinned dependency set')
          assertEvidenceRead({ materialRevisionId: material.id, regionId: citation.regionId, quote: citation.quote }, true)
        }
      }
      const check = result.checks.find(check => check.ruleId === rule.id)!
      check.citations.forEach(citation => assertEvidenceRead(citation))
      const discoveryPolicy = input.spec.schema === 'deeptacit.skill-spec.v3'
      const support = [...rule.citations]
      ruleEvidence.set(rule.id, support)
      if (discoveryPolicy) {
        support.push(...check.citations)
        const records = rule.discoveryReferences ?? [], assessments = check.reasoningAssessments ?? []
        if (new Set(assessments.map(item => item.knowledgeRevisionId)).size !== assessments.length || assessments.some(item => !records.some(record => record.knowledgeRevisionId === item.knowledgeRevisionId)))
          throw new Error('Reasoning assessments must reference exact pinned knowledge revisions')
        if (rule.nature === 'inference' && !records.length) throw new Error('Inference rule lacks its auditable knowledge argument')
        for (const record of records) {
          const assessment = assessments.find(item => item.knowledgeRevisionId === record.knowledgeRevisionId)?.assessment
          for (const citation of [...discoveryCitations(record.discovery), ...assessmentCitations(assessment)]) {
            const material = input.source.dependencies.find(item => item.kind === 'material' && item.objectId === citation.sourceId) ?? repository.latest(binding.caseId, citation.sourceId)
            if (material?.kind !== 'material') throw new Error('Reasoning evidence is outside pinned business sources')
            const pinned = { materialRevisionId: material.id, regionId: citation.regionId, quote: citation.quote }
            assertEvidenceRead(pinned, input.source.dependencies.some(item => item.id === material.id))
            reasoningEvidence.set(domainDigest(pinned), pinned)
            support.push(pinned)
          }
          if (check.verdict === 'supported') {
            try { assertReasoningSupported(record.discovery, assessment, input.spec.questions.filter(question => question.impact?.resolution === 'runtime' && question.ruleIds.includes(rule.id)).flatMap(question => question.inputKey ? [question.inputKey] : [])) }
            catch (error) {
              const unresolved = assessment?.premiseChecks.filter(item => item.verdict !== 'supported'
                && !(item.verdict === 'bounded' && record.discovery.premises.find(premise => premise.id === item.id)?.role === 'runtime_input'))
                .map(item => item.id) ?? []
              throw new Error(`Supported rule ${rule.id}, knowledge ${record.knowledgeRevisionId}: ${error instanceof Error ? error.message : String(error)}`
                + (unresolved.length ? '; unresolved core premises: ' + unresolved.join(', ') : '')
                + '. Negative verdicts are accepted with their evidence. Reassess this exact rule; preserve genuine uncertainty as insufficient/contradicted rather than relabel a core premise or discard the failure.')
            }
          }
        }
      }
      if (!discoveryPolicy && check.reasoningAssessments) throw new Error('Reasoning support requires a new v3 candidate; historical checks are not reinterpreted')
      if (check.verdict === 'supported' && (!check.citations.length || !check.scopeSupported || !check.exceptionsSupported || check.gaps.length
        || !discoveryPolicy && rule.nature === 'inference')) throw new Error('Supported rules need evidence, scope and exceptions with no unresolved core premise or gaps (legacy inference requires a new discovery revision). Keep unrelated capability gaps in gapChecks and scope limits in rationale; never remove a real uncertainty affecting this rule.')
    }
    if (input.spec.schema === 'deeptacit.skill-spec.v3') {
      const gaps = result.gapChecks ?? []
      if (gaps.length !== input.spec.questions.length || new Set(gaps.map(item => item.questionId)).size !== gaps.length
        || input.spec.questions.some(question => !gaps.some(item => item.questionId === question.id))) throw new Error('Independently assess every exact gap scope and runtime guard')
      for (const gap of gaps) {
        gap.citations.forEach(citation => assertEvidenceRead(citation))
        if (gap.verdict === 'supported' && (!gap.meaningEstablished || !gap.boundarySafe || !gap.localitySupported || !gap.citations.length))
          throw new Error('Runtime gap cannot hide unresolved core semantics or unsafe boundaries')
      }
    } else if (result.gapChecks) throw new Error('Scoped gap checks require skill-spec.v3')
    if (input.spec.procedure) {
      const targets = procedureReviewTargets(input.spec.procedure, input.spec.delivery), ids = new Set(result.procedureChecks?.map(check => check.targetId))
      if (result.procedureDigest !== procedureDigest(input.spec.procedure) || ids.size !== result.procedureChecks?.length
        || ids.size !== targets.length || targets.some(target => !ids.has(target.id)))
        throw new Error('Independently check every exact procedure condition, node, edge, completion and path against its digest')
      const provenance = JSON.parse(input.bundle.files.find(file => file.path === 'provenance/procedure-refs.json')!.content) as { targets: { id: string; ruleIds: string[] }[] }
      const inconsistentSupport: { targetId: string; unsupportedRuleIds: string[]; missingRuleEvidence: string[]; missingCitations: boolean; unresolvedGaps: boolean }[] = []
      for (const check of result.procedureChecks!) {
        check.citations.forEach(citation => assertEvidenceRead(citation))
        for (const citation of check.methodCitations ?? []) assertEngineeringMethodCitation(input.spec.procedure.engineeringMethods ?? [], citation)
        if (check.verdict === 'supported' && input.spec.procedure.engineeringMethods?.length && !check.methodCitations?.length)
          throw new Error('Supported procedure target requires pinned engineering method citations: ' + check.targetId)
        const rules = provenance.targets.find(target => target.id === check.targetId)!.ruleIds
        if (check.verdict === 'supported') {
          const unsupportedRuleIds = rules.filter(id => result.checks.find(item => item.ruleId === id)?.verdict !== 'supported')
          const missingRuleEvidence = rules.filter(id => !ruleEvidence.get(id)!.some(citation => check.citations.some(actual => actual.materialRevisionId === citation.materialRevisionId
            && actual.regionId === citation.regionId && citation.quote.includes(actual.quote))))
          if (!check.citations.length || check.gaps.length || unsupportedRuleIds.length || missingRuleEvidence.length)
            inconsistentSupport.push({ targetId: check.targetId, unsupportedRuleIds, missingRuleEvidence,
              missingCitations: !check.citations.length, unresolvedGaps: !!check.gaps.length })
        }
      }
      // A single unsupported business rule can affect many targets. Report the
      // whole bounded set instead of making a verifier resend a large review for
      // each target. Truthful negative targets still retain their own evidence.
      if (inconsistentSupport.length) throw new Error('Supported procedure elements require independently supported rules, evidence and no gaps: '
        + JSON.stringify(inconsistentSupport.slice(0, 100))
        + (inconsistentSupport.length > 100 ? '; additional inconsistent targets: ' + (inconsistentSupport.length - 100) : '')
        + '. Reassess every affected target against its exact ruleIds. Method correctness does not establish unsupported business meaning; negative verdicts remain valid.')
    } else if (result.procedureChecks || result.procedureDigest) throw new Error('Legacy Skills have no structured procedure to certify')
    const blockers = result.checks.filter(check => check.verdict !== 'supported').map(check => ({ ruleId: check.ruleId,
      critical: input.spec.rules.find(rule => rule.id === check.ruleId)!.critical, verdict: check.verdict }))
    const gapBlockers = (result.gapChecks ?? []).filter(check => check.verdict !== 'supported').map(check => ({ questionId: check.questionId, verdict: check.verdict }))
    const procedureBlockers = (result.procedureChecks ?? []).filter(check => check.verdict !== 'supported').map(check => ({ targetId: check.targetId, verdict: check.verdict }))
    const calls = settledSkillCalls(repository, binding)
    return repository.write({ key: 'skill-check:' + result.key, caseId: binding.caseId, objectId: 'skill-check-' + input.revision.id,
      kind: 'skill_check', expectedRevision: 0, inputSnapshot: input.revision.inputSnapshot, actor: binding.sessionId, origin: 'agent',
      value: { schema: 'deeptacit.skill-check.v1', requestRevisionId: input.revision.id, candidateRevisionId: input.candidate.id,
        ...(checkpointRevisionId ? { checkpointRevisionId } : {}),
        bundleDigest: input.request.bundleDigest, checks: result.checks, blockers: [...blockers, ...procedureBlockers, ...gapBlockers],
        ...(input.spec.schema === 'deeptacit.skill-spec.v3' ? { discoveryPolicy: 'evidence-discovery.v1', gapChecks: result.gapChecks ?? [], reasoningEvidence: [...reasoningEvidence.values()] } : {}),
        ...(input.spec.procedure ? { procedureDigest: result.procedureDigest, procedureChecks: result.procedureChecks } : {}),
        status: blockers.length || procedureBlockers.length || gapBlockers.length ? 'needs_evidence' : 'supported',
        expertConfirmation: false, trace: skillReviewDeliveries(repository, binding), execution: { ticketId: binding.ticketId, assignmentId: binding.assignmentId, sessionId: binding.sessionId }, ...calls },
      event: { kind: 'skill.check_submitted', mandateId: binding.mandateId, source: 'agent', actor: binding.sessionId,
        causeId: 'evt-' + domainDigest([input.revision.id, 'skill.check_requested']), summary: '独立逐规则核验已记录；不代表行为评测通过或专家确认。' } })
  })
}
