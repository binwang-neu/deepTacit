/** Read-only use qualification from pinned independent checks. No tasks, leases, publication or approval state. */
import { z } from 'zod'
import { type DomainRepository, domainDigest } from '../domain/repository.ts'
import { revisionChanges } from '../domain/impact.ts'
import { SkillSpecSchema, type SkillCandidateV2 } from './contracts.ts'
import { procedureDigest, procedureReviewTargets } from './procedure.ts'
import { assertReasoningSupported, ReasoningAssessment } from '../domain/discovery.ts'

interface Check {
  candidateRevisionId: string; bundleDigest: string; modelTransport?: string; procedureDigest?: string
  checks: { ruleId: string; verdict: string; scopeSupported: boolean; exceptionsSupported: boolean; gaps: string[];
    reasoningAssessments?: { knowledgeRevisionId: string; assessment: z.infer<typeof ReasoningAssessment> }[] }[]
  procedureChecks?: { targetId: string; verdict: string }[]
  gapChecks?: { questionId: string; verdict: string; meaningEstablished: boolean; boundarySafe: boolean; localitySupported: boolean }[]
}
export function skillQualification(repository: DomainRepository, caseId: string, candidateId: string) {
  const candidate = repository.revision(candidateId), value = candidate?.value as SkillCandidateV2 | undefined
  if (!candidate || candidate.caseId !== caseId || candidate.kind !== 'skill_candidate' || value?.schema !== 'deeptacit.skill-candidate.v2') throw new Error('Qualification requires an exact capability candidate')
  const spec = SkillSpecSchema.parse((repository.revision(value.specRevisionId)?.value as { spec: unknown }).spec)
  const checkRevision = repository.revisions(caseId).filter(item => item.kind === 'skill_check' && (item.value as Check).candidateRevisionId === candidateId).at(-1)
  const check = checkRevision?.value as Check | undefined
  const independent = !!checkRevision && checkRevision.actor !== candidate.actor && check?.bundleDigest === value.bundleDigest
    && !revisionChanges(repository, caseId, checkRevision.id).length
  const current = repository.latest(caseId, candidate.objectId)?.id === candidate.id && !revisionChanges(repository, caseId, candidate.id).length
  const capabilities = spec.steps.map(step => {
    const blockers: string[] = []
    if (!current) blockers.push('候选或依据已变化')
    if (!independent) blockers.push('缺少当前独立核验')
    const rules = step.ruleIds.map(id => {
      const rule = spec.rules.find(item => item.id === id)!, assessment = check?.checks.find(item => item.ruleId === id)
      let supported = !!independent && assessment?.verdict === 'supported' && assessment.scopeSupported && assessment.exceptionsSupported && !assessment.gaps.length
      if (supported && rule.nature === 'inference') {
        if (!rule.discoveryReferences?.length) supported = false
        else for (const record of rule.discoveryReferences) {
          try { assertReasoningSupported(record.discovery, assessment?.reasoningAssessments?.find(item => item.knowledgeRevisionId === record.knowledgeRevisionId)?.assessment, spec.questions.filter(question => question.impact?.resolution === 'runtime' && question.impact.capabilityKeys.includes(step.id) && question.ruleIds.includes(rule.id)).flatMap(question => question.inputKey ? [question.inputKey] : [])) }
          catch { supported = false }
        }
      }
      if (!supported) blockers.push('规则尚未获得独立支持：' + id)
      return { ruleId: id, origin: rule.nature, support: supported ? 'supported' : assessment?.verdict === 'contradicted' ? 'counterevidence' : assessment && !assessment.scopeSupported ? 'scope_unclear' : 'untested' }
    })
    const gaps = spec.questions.filter(question => {
      const sharesRule = !question.ruleIds.length || question.ruleIds.some(id => step.ruleIds.includes(id))
      if (!question.impact) return sharesRule
      const locality = check?.gapChecks?.find(item => item.questionId === question.id)
      // An author cannot exclude another use of a shared rule by labeling a gap local.
      // The independent checker may confirm locality even when core meaning is unresolved.
      return question.impact.capabilityKeys.includes(step.id) || sharesRule && (!locality?.localitySupported || !locality.boundarySafe)
    })
    for (const gap of gaps) {
      const checked = check?.gapChecks?.find(item => item.questionId === gap.id)
      // Missing release evidence is not a prerequisite for isolated consumption.
      // The author label alone is insufficient: an independent check must confirm
      // both the safe boundary and locality. Rule and procedure support above/below
      // remain mandatory, and publication still uses its separate full gates.
      if (independent && gap.impact?.resolution === 'release' && checked?.verdict !== 'contradicted'
        && checked?.boundarySafe && checked.localitySupported) continue
      if (!gap.impact || ['capability', 'investigate'].includes(gap.impact.resolution)
        || checked?.verdict !== 'supported' || !checked.meaningEstablished || !checked.boundarySafe || !checked.localitySupported) blockers.push('缺口需调查或核对作用域：' + gap.id)
    }
    const targets = spec.procedure ? procedureReviewTargets(spec.procedure, spec.delivery).filter(item => item.flowId === step.id) : []
    if (!spec.procedure || check?.procedureDigest !== procedureDigest(spec.procedure)
      || targets.some(item => !check?.procedureChecks?.some(actual => actual.targetId === item.id && actual.verdict === 'supported'))) blockers.push('对应规程路径尚未独立核验')
    if (spec.toolDependencies.some(tool => tool.required)) blockers.push('实际隔离消费环境不提供声明的必需工具')
    return { key: step.id, rules, gaps: gaps.map(item => ({ id: item.id, impact: item.impact ?? null })),
      restrictedTrial: blockers.length === 0, blockers }
  })
  const projection = { schema: 'deeptacit.skill-qualification.v1', candidateRevisionId: candidateId, candidateDigest: candidate.digest,
    checkRevisionId: checkRevision?.id, independent, realModelEvidence: independent && check?.modelTransport === 'network',
    stage: 'independent_check_projection', capabilities, formalRelease: 'requires_real_behavior_business_evidence_and_human_approval' }
  return { ...projection, digest: domainDigest(projection) }
}
export function restrictedTrialEligibility(repository: DomainRepository, caseId: string, candidateId: string, keys: string[]) {
  const qualification = skillQualification(repository, caseId, candidateId)
  if (!keys.length || new Set(keys).size !== keys.length || !qualification.realModelEvidence
    || keys.some(key => !qualification.capabilities.some(item => item.key === key && item.restrictedTrial)))
    throw new Error('Restricted trial requires real independent support for every selected capability; use diagnostic mode for investigation')
  return { purpose: 'restricted' as const, capabilityKeys: keys, checkRevisionId: qualification.checkRevisionId!, digest: qualification.digest }
}
