import { domainDigest, type DomainRepository } from './repository.ts'
import type { DomainRevision } from './contracts.ts'
import { revalidationContext } from './revalidation-context.ts'
import { revalidationItems } from './revalidation.ts'

type ReviewItem = ReturnType<typeof revalidationItems>[number]
type Target = { revisionId: string; ownerId: string; changes: string[] }

export const authorizedReviewNote = '依据当前授权的变化材料，定向复核此确切原对象；保留原key、scope、owner与历史，通过独立核验后才更新结论。'

/** Queue exact components first and let their owner package wait for the component work. */
export function revalidationHandoff(repository: DomainRepository, caseId: string, items = revalidationItems(repository, caseId)) {
  const revisions = repository.revisions(caseId)
  const owners = new Map<string, string>()
  for (const revision of revisions) {
    if (revision.kind !== 'candidate') continue
    const value = revision.value as { componentRevisionIds?: string[]; graphRevisionIds?: string[] }
    for (const id of [...value.componentRevisionIds ?? [], ...value.graphRevisionIds ?? []]) owners.set(id, revision.objectId)
  }
  const ownerOf = (item: ReviewItem) => item.kind === 'candidate' ? item.objectId
    : owners.get(item.retry?.revisionId ?? item.revisionId) ?? owners.get(item.revisionId) ?? item.objectId
  const directComponent = (item: ReviewItem) => item.kind === 'knowledge' || item.kind === 'artifact'
  const componentOwners = new Set(items.filter(directComponent).map(ownerOf))
  const busy = new Set(items.filter(item => ['queued', 'running', 'verifying'].includes(item.status)).map(ownerOf))
  const latest = new Map(revisions.map(item => [item.objectId, item.id]))
  const targets = items.flatMap(item => {
    const ownerId = ownerOf(item), revisionId = item.retry?.revisionId ?? item.revisionId
    if (latest.get(item.objectId) !== revisionId || !directComponent(item) && (item.kind !== 'candidate' || componentOwners.has(ownerId))
      || item.status !== 'pending' && !item.retry) return []
    return [{ revisionId, ownerId, changes: [...new Set(item.paths.map(path => path.causeId))].sort() }]
  })
  return { targets, busy }
}

export function reviewHandoffTargets(revision: DomainRevision | undefined): Target[] | undefined {
  if (revision?.kind !== 'delegation_message' || revision.origin !== 'user') return
  const value = revision.value as { action?: string; targets?: Target[] }
  if (value.action === 'revalidation_handoff') return value.targets
}

export function handedOffReviews(history: DomainRevision[], goalIndex: number) {
  return history.slice(goalIndex).flatMap(revision => reviewHandoffTargets(revision) ?? [])
}

export function reviewHandoffMandate(repository: DomainRepository, receipt: DomainRevision) {
  const event = repository.event('evt-' + domainDigest([receipt.id, 'delegation.submitted']))
  const mandate = event && repository.mandate(event.mandateId)
  return mandate?.active && mandate.caseId === receipt.caseId ? mandate : undefined
}

export function activeReviewHandoffs(repository: DomainRepository, history: DomainRevision[], goalIndex: number) {
  return history.slice(goalIndex).flatMap(receipt => {
    const targets = reviewHandoffTargets(receipt)
    return targets?.length && reviewHandoffMandate(repository, receipt) ? [{ receipt, targets }] : []
  })
}

/** The same grant check applies when the Router or the durable queue starts a saved handoff. */
export function requestHandedOffReview(repository: DomainRepository, receipt: DomainRevision, request: (approvalId: string) => DomainRevision) {
  try {
    return repository.store.atomic(() => {
      const approved = reviewHandoffMandate(repository, receipt)
      if (!approved) return
      const result = request(approved.id)
      const event = repository.event('evt-' + domainDigest([result.id, 'investigation.requested']))
      const scope = event && revalidationContext(repository, event)
      if (!event || !scope?.sourceIds.length || repository.mandate(event.mandateId)?.budgetId !== approved.budgetId
        || !scope.sourceIds.every(repository.sourceScope(approved.id))) throw new ReviewScopeChanged()
      return result
    })
  } catch (error) {
    if (error instanceof ReviewScopeChanged || error instanceof Error && error.message === 'Revalidation owner exceeds authorized material scope') return
    throw error
  }
}

/** Rolls back an exact request whose sources exceed the saved handoff. */
class ReviewScopeChanged extends Error {}

export function unassignedHandoffReviews(plan: ReturnType<typeof revalidationHandoff>, authorized: Target[]) {
  const assigned = new Set(authorized.map(target => domainDigest(target)))
  return plan.targets.filter(target => !assigned.has(domainDigest(target)))
}

export function readyHandoffReviews(plan: ReturnType<typeof revalidationHandoff>, authorized: Target[]) {
  const allowed = new Set(authorized.map(target => domainDigest(target)))
  const busy = new Set(plan.busy)
  return plan.targets.filter(target => {
    if (busy.has(target.ownerId) || !allowed.has(domainDigest(target))) return false
    busy.add(target.ownerId)
    return true
  })
}
