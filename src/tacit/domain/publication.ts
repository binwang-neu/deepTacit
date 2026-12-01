import { ReasoningAssessment, assertReasoningSupported } from './discovery.ts'
/** Pure publication gates; no task loop, phase controller or independent retry state. */
import { z } from 'zod'
import { graphItems } from '../work-graph/contracts.ts'
import { type Output } from '../execution/types.ts'
import { type DomainRepository, domainDigest } from './repository.ts'
import { unchangedRevalidation, type DomainRevision } from './contracts.ts'
import { revisionChanges } from './impact.ts'

export const ClaimCheckSchema = z.object({ group: z.enum(['matters', 'knowledge', 'artifacts', 'answers', 'graph']), key: z.string().min(1).max(160),
  verdict: z.enum(['supported', 'contradicted', 'insufficient']), reasoning: z.string().trim().min(1).max(3000), reasoningAssessment: ReasoningAssessment.optional(),
  citations: z.array(z.object({ sourceId: z.string().min(1), regionId: z.string().min(1), quote: z.string().trim().min(1).max(2000) }).strict()).max(20),
}).strict()
export type ClaimCheck = z.infer<typeof ClaimCheckSchema>
export const candidateOutput = (revision: DomainRevision) => (revision.value as { output: Output }).output
export function claimTargets(output: Output) {
  return [ ...(['matters', 'knowledge', 'artifacts'] as const).flatMap(group => output[group].map(item => ({ group, key: item.key }))),
    ...graphItems(output.workGraph).map(item => ({ group: 'graph' as const, key: item.key })),
    ...output.questions.filter(item => item.answer).map(item => ({ group: 'answers' as const, key: item.key })) ]
}
export function validateChecks(output: Output, verdict: string, checks: ClaimCheck[], options?: { requireApplicationCoverage: boolean }): ClaimCheck[] {
  const targets = new Set(claimTargets(output).map(target => target.group + ':' + target.key)), seen = new Set<string>()
  for (const raw of checks) {
    const check = ClaimCheckSchema.parse(raw), key = check.group + ':' + check.key
    if (!targets.has(key) || seen.has(key)) throw new Error('Verification check is unknown or duplicated')
    if (check.verdict !== 'insufficient' && !check.citations.length) throw new Error('A claim verdict requires independently read evidence')
    if (check.group === 'knowledge' && check.verdict === 'supported') {
      const finding = output.knowledge.find(item => item.key === check.key)!
      if (finding.discovery) assertReasoningSupported(finding.discovery, check.reasoningAssessment,
        (finding.rule?.requiredInputs ?? []).map(input => input.split(/[：:]/, 1)[0]!.trim()), options)
    }
    seen.add(key)
  }
  if (verdict === 'supported' && (!targets.size || targets.size !== seen.size || checks.some(check => check.verdict !== 'supported')))
    throw new Error('Supported verification requires evidence for every publishable item')
  if (verdict === 'contradicted' && !checks.some(check => check.verdict === 'contradicted')) throw new Error('Contradiction requires an identified item')
  return checks
}
export function publication(repository: DomainRepository, caseId: string, candidateId: string, snapshot: string) {
  const candidate = repository.revision(candidateId)
  if (!candidate || candidate.caseId !== caseId || candidate.kind !== 'candidate' || repository.latest(caseId, candidate.objectId)?.id !== candidateId
    || candidate.inputSnapshot !== snapshot) throw new Error('Cannot publish missing, superseded or stale candidate')
  if (unchangedRevalidation(candidate)) throw new Error('A no-change review receipt does not publish a new business result')
  if (revisionChanges(repository, caseId, candidateId).length) throw new Error('Candidate has unresolved evidence changes')
  const verification = repository.latest(caseId, 'verification-' + candidateId)
  const value = verification?.value as { verdict?: string; candidateRevisionId?: string; checks?: ClaimCheck[] } | undefined
  if (!verification || value?.candidateRevisionId !== candidateId || value.verdict !== 'supported') throw new Error('Independent verification has not passed')
  if (verification.kind !== 'verification' || verification.inputSnapshot !== candidate.inputSnapshot) throw new Error('Independent verification has a different input snapshot')
  if (revisionChanges(repository, caseId, verification.id).length) throw new Error('Independent verification depends on changed evidence')
  if (candidate.actor === verification.actor) throw new Error('Verification must have an independent Session identity')
  validateChecks(candidateOutput(candidate), 'supported', value.checks ?? [])
  return { candidateRevisionId: candidateId, verificationRevisionId: verification.id, output: candidateOutput(candidate),
    status: 'machine_verified' as const, expertConfirmation: false, evidenceDigest: domainDigest(candidate.value), inputSnapshot: snapshot }
}
