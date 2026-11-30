import { readProjection } from './read-projection.ts'
/** Read-only candidate lineage and assurance projection. Never advances tasks or publishes. */
import type { DomainRevision, TacitDomainEvent } from './contracts.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { materialSnapshot } from './materials.ts'
import { caseImpact } from './impact.ts'
import { claimTargets, publication, type ClaimCheck } from './publication.ts'
import type { Output } from '../execution/types.ts'
import { safeText } from '../data-policy.ts'
import { revalidationContext } from './revalidation-context.ts'
import { unchangedRevalidation } from './contracts.ts'

export function eventCandidate(repository: DomainRepository, event: TacitDomainEvent) {
  const revision = repository.objectRevision(event.caseId, event.objectId, event.revision)
  const candidate = event.kind === 'candidate.submitted' && revision?.kind === 'candidate' ? revision
    : event.kind === 'verification.submitted' && revision?.kind === 'verification'
      ? repository.revision((revision.value as { candidateRevisionId: string }).candidateRevisionId)
      : revalidationContext(repository, event)?.owner ?? undefined
  return candidate?.caseId === event.caseId && candidate.kind === 'candidate' ? candidate : undefined
}

/** Use original candidate scope, rather than candidate/verification storage IDs, across worker handoffs. */
export function candidateScope(repository: DomainRepository, candidate: DomainRevision, mandateId: string) {
  const value = candidate.value as { matterId?: string; inputSourceIds?: string[] }
  return { matterId: value.matterId ?? candidate.objectId,
    sourceIds: [...new Set(value.inputSourceIds ?? repository.mandate(mandateId)?.sourceIds ?? [])].sort() }
}

export function caseOutcomes(repository: DomainRepository, caseId: string) {
  return readProjection(repository, JSON.stringify(['outcomes', caseId]), () => calculateCaseOutcomes(repository, caseId))
}

function calculateCaseOutcomes(repository: DomainRepository, caseId: string) {
  const revisions = repository.revisions(caseId), latest = new Map(revisions.map(revision => [revision.objectId, revision]))
  const changed = new Set(caseImpact(repository, caseId).affected.map(item => item.revisionId))
  const items = [...latest.values()].filter(candidate => candidate.kind === 'candidate' && !unchangedRevalidation(candidate)).map(candidate => {
    const value = candidate.value as { matterId?: string; inputSourceIds?: string[]; output?: Output }
    const verification = latest.get('verification-' + candidate.id)
    const check = verification?.kind === 'verification' ? verification.value as { candidateRevisionId?: string; verdict?: string; reason?: string; checks?: ClaimCheck[] } : undefined
    const exact = check?.candidateRevisionId === candidate.id
    const sourceCurrent = candidate.inputSnapshot === materialSnapshot(repository, caseId, value.inputSourceIds)
    const needsRevalidation = !sourceCurrent || changed.has(candidate.id) || !!verification && changed.has(verification.id)
    let publishable = false, publicationBlocker: string | undefined
    try { publication(repository, caseId, candidate.id, materialSnapshot(repository, caseId, value.inputSourceIds)); publishable = true }
    catch (error) { publicationBlocker = safeText(error instanceof Error ? error.message : 'Publication checks failed') }
    const published = [...latest.values()].findLast(revision => revision.kind === 'publication'
      && (revision.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id)
    const recordedVerificationId = (published?.value as { verificationRevisionId?: string } | undefined)?.verificationRevisionId
    const reviews = revisions.filter(revision => revision.kind === 'review' && revision.origin === 'expert'
      && (revision.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id)
    const review = reviews.at(-1), reviewValue = review?.value as { decision?: string; expertConfirmation?: boolean } | undefined
    const checks = exact ? check.checks ?? [] : []
    let targets: ReturnType<typeof claimTargets> = []
    // Migrated manual results have no structured output; do not invent machine verification targets.
    try { if (value.output) targets = claimTargets(value.output) } catch { /* Legacy/malformed output stays unpublishable. */ }
    const targetKeys = new Set(targets.map(target => target.group + ':' + target.key))
    const matched = checks.filter(item => targetKeys.has(item.group + ':' + item.key))
    return { candidateRevisionId: candidate.id, candidateObjectId: candidate.objectId, revision: candidate.revision,
      matterId: value.matterId, title: safeText(value.output?.matters?.[0]?.title ?? candidate.objectId),
      origin: candidate.origin, investigatorSessionId: candidate.origin === 'agent' ? candidate.actor : undefined,
      needsRevalidation, verification: { revisionId: verification?.id, sessionId: verification?.actor,
        verdict: exact ? check.verdict : undefined, independent: !!verification && verification.actor !== candidate.actor,
        reason: exact && check.reason ? safeText(check.reason) : undefined,
        checks: checks.map(item => ({ group: item.group, key: item.key, verdict: item.verdict, reasoning: safeText(item.reasoning) })),
        targets: targets.length, checked: new Set(matched.map(item => item.group + ':' + item.key)).size,
        supported: new Set(matched.filter(item => item.verdict === 'supported').map(item => item.group + ':' + item.key)).size },
      publication: { publishable, blocker: publicationBlocker, revisionId: published?.id,
        current: !!published && publishable && !changed.has(published.id) && recordedVerificationId === verification?.id,
        expectedRevision: latest.get('publication-' + candidate.objectId)?.revision ?? 0 },
      expert: { reviewRevisionId: review?.id, decision: reviewValue?.decision, actor: review?.actor,
        confirmed: !needsRevalidation && reviewValue?.decision === 'confirm' && reviewValue.expertConfirmation === true,
        confirmationRecorded: reviews.some(item => (item.value as { expertConfirmation?: boolean }).expertConfirmation === true),
        reviewCount: reviews.length } }
  })
  return { caseId, items, digest: domainDigest({ caseId, items }) }
}
