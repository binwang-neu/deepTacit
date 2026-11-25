/** Read-only authoring baseline. Never includes evaluation inputs, answers or scores. */
import type { DomainRevision } from '../domain/contracts.ts'
import { revisionDependencies } from '../domain/impact.ts'
import type { DomainRepository } from '../domain/repository.ts'
import { SkillRequestSchema, SkillSpecSchema, type SkillCandidate } from './contracts.ts'
import { currentSkillRequest } from './service.ts'

/** Exact post-request check feedback for continuation. Never includes trials or evaluation answers. */
export function skillAuthorFeedback(repository: DomainRepository, requestRevisionId: string, mandateId: string, reviewRevisionId: string) {
  const input = currentSkillRequest(repository, requestRevisionId, mandateId)
  const review = repository.revision(reviewRevisionId)
  if (review?.caseId !== input.revision.caseId || review.kind !== 'skill_check') throw new Error('Read an exact authorized independent Skill check')
  const value = review.value as { candidateRevisionId: string; bundleDigest: string; status: string; blockers: unknown[];
    checks: unknown[]; gapChecks?: unknown[]; procedureDigest?: string; procedureChecks?: unknown[] }
  const candidate = repository.revision(value.candidateRevisionId), candidateValue = candidate?.value as SkillCandidate | undefined
  if (candidate?.kind !== 'skill_candidate' || candidate.caseId !== input.revision.caseId
    || candidateValue?.requestRevisionId !== requestRevisionId || candidateValue.bundleDigest !== value.bundleDigest
    || review.actor === candidate.actor) throw new Error('Feedback does not belong to this authoring request and independent check')
  const revisions = repository.revisions(input.revision.caseId), known = new Map(revisions.map(item => [item.id, item]))
  const edges = revisionDependencies(revisions), seen = new Set<string>()
  const visit = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    const item = known.get(id)
    if (!item || item.kind === 'material' && !repository.sourceAllowed(mandateId, item.objectId, new Set(), input.request.sourceIds))
      throw new Error('Feedback evidence is outside the current authorized scope')
    for (const dependency of edges.filter(edge => edge.revisionId === id)) visit(dependency.dependsOn)
  }
  visit(review.id)
  return { schema: 'deeptacit.skill-author-feedback.v1', requestRevisionId, review: {
    id: review.id, revision: review.revision, digest: review.digest, at: review.at, actor: review.actor,
    candidateRevisionId: candidate.id, bundleDigest: value.bundleDigest, status: value.status, blockers: value.blockers, checks: value.checks,
    ...(value.gapChecks ? { gapChecks: value.gapChecks } : {}),
    ...(value.procedureDigest ? { procedureDigest: value.procedureDigest, procedureChecks: value.procedureChecks } : {}),
  }, notice: 'Exact independent check feedback for revision guidance. Not original evidence, current support or expert approval. Re-read originals. Evaluation scenarios, answers and scores are excluded.' }
}

export function skillAuthorHistory(repository: DomainRepository, requestRevisionId: string, mandateId: string) {
  const input = currentSkillRequest(repository, requestRevisionId, mandateId)
  // Repository insertion order fixes the baseline even when timestamps coincide.
  // Later results must not change a paged historical handoff during authoring.
  const revisions = repository.revisions(input.revision.caseId)
  const before = revisions.slice(0, revisions.findIndex(item => item.id === input.revision.id))
  const known = new Map(before.map(item => [item.id, item]))
  const edges = revisionDependencies(before)
  const permitted = (revision: DomainRevision, seen = new Set<string>()): boolean => {
    if (seen.has(revision.id)) return true
    seen.add(revision.id)
    if (revision.kind === 'material' && !repository.sourceAllowed(mandateId, revision.objectId, new Set(), input.request.sourceIds)) return false
    return edges.filter(edge => edge.revisionId === revision.id).every(edge => {
      const dependency = known.get(edge.dependsOn)
      return !!dependency && permitted(dependency, seen)
    })
  }
  const metadata = ({ id, revision, digest, at }: DomainRevision) => ({ id, revision, digest, at })
  const notice = 'Historical draft and review feedback are revision guidance, not original evidence, current verification or expert approval. Re-read authorized originals. Evaluation scenarios and answers are excluded.'
  for (const candidate of before.filter(item => item.kind === 'skill_candidate').reverse()) {
    const value = candidate.value as SkillCandidate, prior = known.get(value.requestRevisionId)
    if (prior?.kind !== 'skill_request') continue
    const parsed = SkillRequestSchema.safeParse(prior.value)
    if (!parsed.success) continue
    const sameLineage = input.request.schema === 'deeptacit.skill-request.v2' && parsed.data.schema === 'deeptacit.skill-request.v2'
      ? input.request.lineageId === parsed.data.lineageId : prior.objectId === input.revision.objectId
    if (!sameLineage || !parsed.data.sourceIds.every(id => repository.sourceAllowed(mandateId, id, new Set(), input.request.sourceIds))) continue
    const specRevision = known.get(value.specRevisionId)
    const spec = SkillSpecSchema.safeParse((specRevision?.value as { spec?: unknown } | undefined)?.spec)
    if (specRevision?.kind !== 'skill_spec' || !spec.success || spec.data.name !== parsed.data.name || !permitted(candidate)
      || value.dependencies.some(id => !known.has(id) || !permitted(known.get(id)!))) continue
    const citationsAllowed = (citations: { materialRevisionId: string }[]) => citations.every(citation => {
      const source = known.get(citation.materialRevisionId)
      return source?.kind === 'material' && permitted(source)
    })
    if (!spec.data.rules.every(rule => citationsAllowed(rule.citations))) continue
    const checks = before.filter(item => item.kind === 'skill_check').flatMap(item => {
      const review = item.value as { candidateRevisionId: string; bundleDigest: string; status: string; blockers: unknown[];
        checks: { citations: { materialRevisionId: string }[] }[]; gapChecks?: { citations: { materialRevisionId: string }[] }[]; procedureDigest?: string;
        procedureChecks?: { citations: { materialRevisionId: string }[] }[] }
      if (review.candidateRevisionId !== candidate.id || review.bundleDigest !== value.bundleDigest
        || !permitted(item) || ![...review.checks, ...review.procedureChecks ?? [], ...review.gapChecks ?? []].every(check => citationsAllowed(check.citations))) return []
      return [{ ...metadata(item), status: review.status, blockers: review.blockers, checks: review.checks,
        ...(review.gapChecks ? { gapChecks: review.gapChecks } : {}),
        ...(review.procedureDigest ? { procedureDigest: review.procedureDigest, procedureChecks: review.procedureChecks } : {}) }]
    })
    return { schema: 'deeptacit.skill-author-history.v1', requestRevisionId: input.revision.id,
      baseline: { ...metadata(candidate), bundleDigest: value.bundleDigest, blockers: value.blockers,
        requestRevisionId: prior.id, specRevisionId: specRevision.id, spec: spec.data, checks }, notice }
  }
  return { schema: 'deeptacit.skill-author-history.v1', requestRevisionId: input.revision.id, baseline: null, notice }
}
