import { domainDigest, type DomainRepository } from './repository.ts'
import type { DomainRevision } from './contracts.ts'
import { revalidationItems } from './revalidation.ts'

type ReviewItem = ReturnType<typeof revalidationItems>[number]
type Target = { revisionId: string; ownerId: string; changes: string[] }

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
