/** Exact server-owned revalidation handoff. This contains context, never a second task lifecycle. */
import { unchangedRevalidation, type DomainRevision, type TacitDomainEvent } from './contracts.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { materialSnapshot } from './materials.ts'
import { revisionChanges } from './impact.ts'
import { caseImpact } from './impact.ts'
import { observationAcquisition } from './observations.ts'

export function revalidationChangeDigest(changes: ReturnType<typeof revisionChanges>) {
  return domainDigest(changes.map(change => domainDigest(change)).sort())
}

export function unchangedRevalidationCurrent(repository: DomainRepository, candidate: DomainRevision) {
  const receipt = unchangedRevalidation(candidate)
  if (!receipt) return true
  const target = repository.revision(receipt.targetRevisionId)
  return !!target && target.caseId === candidate.caseId && repository.latest(target.caseId, target.objectId)?.id === target.id
    && revalidationChangeDigest(revisionChanges(repository, target.caseId, target.id)) === receipt.changeDigest
}

export function revalidationContext(repository: DomainRepository, event: TacitDomainEvent) {
  if (event.kind !== 'investigation.requested') return undefined
  const request = repository.objectRevision(event.caseId, event.objectId, event.revision)
  const workRequest = (request?.value as { workRequest?: { targetPurpose?: string; revalidationRevisionId?: string; continuation?: { revalidationSourceIds?: string[] } } } | undefined)?.workRequest
  const purpose = workRequest?.targetPurpose === 'refinement' ? 'refinement' : 'revalidation'
  const targetId = workRequest?.revalidationRevisionId
  if (!targetId) return undefined
  const target = repository.revision(targetId), mandate = repository.mandate(event.mandateId)
  if (!target || target.caseId !== event.caseId || !mandate?.active) throw new Error('Invalid revalidation target authorization')
  const revisions = repository.revisions(event.caseId)
  const atRequest = revisions.slice(0, revisions.findIndex(item => item.id === request!.id))
  const originalOwner = target.kind === 'candidate' ? target : atRequest.findLast(item => item.kind === 'candidate' &&
    [...(item.value as { componentRevisionIds?: string[] }).componentRevisionIds ?? [],
      ...(item.value as { graphRevisionIds?: string[] }).graphRevisionIds ?? []].includes(target.id))
  const owner = originalOwner && repository.latest(event.caseId, originalOwner.objectId)
  const value = originalOwner?.value as { matterId?: string; inputSourceIds?: string[] } | undefined
  const originalSources = value?.inputSourceIds ?? mandate.sourceIds
  const ownerIndex = originalOwner ? atRequest.findIndex(item => item.id === originalOwner.id) : -1
  const impact = caseImpact(repository, event.caseId)
  const dependencies = impact.dependencies.filter(item => item.revisionId === target.id)
  const changes = impact.affected.filter(item => item.revisionId === target.id)
  const causeIds = new Set(changes.map(item => item.causeId))
  const observationMaterials = [...new Set(atRequest.filter(item => causeIds.has(item.id))
    .flatMap(item => observationAcquisition(item)?.materialRevisionIds ?? []))]
  const observationSourceIds = [...new Set(observationMaterials.flatMap(id => {
    const material = repository.revision(id)
    return material?.kind === 'material' && material.caseId === event.caseId ? [material.objectId] : []
  }))]
  // Keep the original task subset, adding only material identities acquired AFTER
  // that owner. Existing unrelated case materials do not silently widen the task.
  const firstMaterials = new Map<string, number>()
  atRequest.forEach((item, index) => { if (item.kind === 'material' && !firstMaterials.has(item.objectId)) firstMaterials.set(item.objectId, index) })
  const acquired = ownerIndex < 0 ? [] : mandate.sourceIds.filter(id => (firstMaterials.get(id) ?? -1) > ownerIndex)
  const retainedSources = workRequest?.continuation?.revalidationSourceIds
  const sourceIds = [...new Set([...originalSources, ...(retainedSources ?? (!observationSourceIds.length ? acquired : [])), ...observationSourceIds])].sort()
  if (!sourceIds.every(repository.sourceScope(mandate.id))) throw new Error('Revalidation owner exceeds authorized material scope')
  const enterpriseCauseId = request?.kind === 'artifact' && request.origin === 'agent' && request.actor === 'enterprise-source'
    && request.objectId.startsWith('enterprise-recheck-') ? (request.value as { enterpriseCauseId?: string }).enterpriseCauseId : undefined
  const enterpriseCause = enterpriseCauseId ? repository.revision(enterpriseCauseId) : undefined
  const enterpriseSourceId = enterpriseCause?.caseId === event.caseId && enterpriseCause.kind === 'material'
    && repository.sourceAllowed(mandate.id, enterpriseCause.objectId, new Set(), sourceIds) ? enterpriseCause.objectId : undefined
  const referenced = new Set([...observationMaterials, ...dependencies.map(item => item.dependsOn), ...changes.flatMap(item => [item.causeId, ...item.path])])
  const scope = (target.value as { scope?: unknown }).scope
  return { schema: 'deeptacit.revalidation-handoff.v1', purpose, target, owner: owner ?? null, originalOwner: originalOwner ?? null,
    current: repository.latest(event.caseId, target.objectId)?.id === target.id,
    matterId: value?.matterId ?? originalOwner?.objectId ?? event.objectId, sourceIds, observationSourceIds, enterpriseSourceId,
    componentIdentity: { objectId: target.objectId, kind: target.kind,
      key: (target.value as { key?: string }).key, ...(scope !== undefined ? { scope } : {}), expectedRevision: target.revision },
    dependencies, changes, context: revisions.filter(item => referenced.has(item.id)),
    notice: 'Read the exact target and owner. Preserve matterId, component key and scope to revise the same object. Read original evidence independently; these pages do not count as source reads. Submit a new candidate with the current CAS revision; then an independent verifier must check it. Do not clear invalidations or restore Skill publication.' }
}

/** The independent verifier receives the same immutable before/after identity, never the investigator's read receipts. */
export function revalidationVerificationContext(repository: DomainRepository, event: TacitDomainEvent) {
  if (event.kind !== 'candidate.submitted' || !event.causeId) return undefined
  const proposed = repository.objectRevision(event.caseId, event.objectId, event.revision)
  const targetId = (proposed?.value as { revalidationRevisionId?: string } | undefined)?.revalidationRevisionId
  if (!targetId || proposed?.kind !== 'candidate') return undefined
  const cause = repository.event(event.causeId)
  if (!cause || cause.caseId !== event.caseId || cause.mandateId !== event.mandateId) throw new Error('Missing authorized revalidation lineage')
  const input = revalidationContext(repository, cause)
  if (!input || input.target.id !== targetId) throw new Error('Candidate does not match the exact revalidation target')
  const value = proposed.value as { componentRevisionIds?: string[]; graphRevisionIds?: string[]; inputSourceIds?: string[]; matterId?: string }
  if (value.matterId !== input.matterId || value.inputSourceIds && !value.inputSourceIds.every(repository.sourceScope(event.mandateId)))
    throw new Error('Candidate revalidation scope differs from its authorization')
  const components = [...value.componentRevisionIds ?? [], ...value.graphRevisionIds ?? []].map(id => repository.revision(id))
  if (components.some(item => !item || item.caseId !== event.caseId)) throw new Error('Invalid revalidation component lineage')
  // Keep the original target context intact for comparison. The verifier must also see
  // the actual new dependency edges, rather than infer them from a correction label.
  const revisionIds = new Set([proposed.id, ...components.map(item => item!.id)])
  const impact = caseImpact(repository, event.caseId)
  const dependencies = impact.dependencies.filter(item => revisionIds.has(item.revisionId))
  const changes = impact.affected.filter(item => revisionIds.has(item.revisionId))
  const referenced = new Set([...revisionIds, ...dependencies.map(item => item.dependsOn),
    ...changes.flatMap(item => [item.causeId, ...item.path])])
  const revisions = repository.revisions(event.caseId)
  const latest = new Map(revisions.map(item => [item.objectId, item.id]))
  const proposedContext = { schema: 'deeptacit.revalidation-proposal-context.v1', revisionIds: [...revisionIds],
    dependencies, changes, revisions: revisions.filter(item => referenced.has(item.id)),
    states: revisions.filter(item => revisionIds.has(item.id)).map(item => ({ revisionId: item.id,
      current: latest.get(item.objectId) === item.id, affected: changes.some(change => change.revisionId === item.id) })) }
  const unchanged = unchangedRevalidation(proposed)
  return { ...input, owner: input.originalOwner, proposed, components, proposedContext, unchanged,
    notice: 'Compare the exact original target and owner with the assigned proposed revision and its components (objectId, key, scope, numeric revisions and input snapshots). dependencies/changes/revisions describe the ORIGINAL target; proposedContext separately describes the NEW proposal and components with their actual dependency edges, change causes and current states. A correction label does not prove a dependency was removed. Original target being superseded is expected; judge the assigned new candidate. These are server records, not evidence of business facts or independent source reads. Preserve unknown facts and read originals in your own Session.' }
}

export function revalidationRequest(repository: DomainRepository, revision: DomainRevision) {
  if (revision.kind !== 'case' && !(revision.kind === 'artifact' && revision.origin === 'agent' && revision.actor === 'enterprise-source'
    && revision.objectId.startsWith('enterprise-recheck-'))) return undefined
  const id = (revision.value as { workRequest?: { revalidationRevisionId?: string } }).workRequest?.revalidationRevisionId
  if (!id || !repository.event('evt-' + domainDigest([revision.id, 'investigation.requested']))) return undefined
  const target = id && repository.revision(id)
  return target && target.caseId === revision.caseId ? target : undefined
}

/** Metadata-only comparison; full revision bodies remain available in the existing views. */
export function revalidationDependencyIndex(input: NonNullable<ReturnType<typeof revalidationContext>> |
  NonNullable<ReturnType<typeof revalidationVerificationContext>>) {
  const identity = (revision: DomainRevision) => {
    const { value, ...metadata } = revision
    const component = value as { key?: unknown; scope?: unknown } | null
    return { ...metadata, valueOmitted: true,
      ...revision.kind === 'knowledge' && component ? { componentIdentity: { key: component.key, scope: component.scope } } : {} }
  }
  return { schema: 'deeptacit.revalidation-dependency-index.v1',
    original: { target: identity(input.target), owner: input.owner && identity(input.owner),
      dependencies: input.dependencies, changes: input.changes, revisions: input.context.map(identity) },
    ...'proposedContext' in input ? { proposed: { candidate: identity(input.proposed), components: input.components.map(item => identity(item!)),
      revisionIds: input.proposedContext.revisionIds, dependencies: input.proposedContext.dependencies,
      changes: input.proposedContext.changes, states: input.proposedContext.states,
      revisions: input.proposedContext.revisions.map(identity) } } : {},
    notice: 'This is an exact metadata/dependency index, not revision text or source evidence. Read target/owner and the assigned candidate for full claims; independently read the original sources actually used. The unchanged context view retains all full revision bodies when needed. Reading this index does not establish source coverage or business support.' }
}

/** Review an unchanged component of a partial revalidation after its package was superseded.
 * This permits exact independent assurance only; whole-package publication still requires latest. */
export function reviewableRevalidationCandidate(repository: DomainRepository, candidate: DomainRevision) {
  if (candidate.kind !== 'candidate') return false
  const value = candidate.value as { revalidationRevisionId?: string; inputSourceIds?: string[]; componentRevisionIds?: string[]; graphRevisionIds?: string[] }
  const target = value.revalidationRevisionId && repository.revision(value.revalidationRevisionId)
  if (!target || target.caseId !== candidate.caseId || !['knowledge', 'artifact'].includes(target.kind)
    || !value.inputSourceIds?.length || candidate.inputSnapshot !== materialSnapshot(repository, candidate.caseId, value.inputSourceIds)) return false
  const event = repository.event('evt-' + domainDigest([candidate.id, 'candidate.submitted']))
  try { if (!event || !revalidationVerificationContext(repository, event)) return false } catch { return false }
  const components = [...value.componentRevisionIds ?? [], ...value.graphRevisionIds ?? []].map(id => repository.revision(id))
  if (!components.some(item => item && item.objectId === target.objectId && item.id !== target.id)
    || components.some(item => !item || repository.latest(candidate.caseId, item.objectId)?.id !== item.id || revisionChanges(repository, candidate.caseId, item.id).length)) return false
  return revisionChanges(repository, candidate.caseId, candidate.id).every(change => {
    const newer = repository.revision(change.causeId)
    return change.rootRevisionId === candidate.id && newer?.kind === 'candidate' && newer.objectId === candidate.objectId && newer.revision > candidate.revision
      && change.reason === '候选已有较新修订，原发布不能作为当前结论'
  })
}

/** Same evidence gate for dispatch planning and an independent verification handoff. */
export function verificationEvidenceCurrent(repository: DomainRepository, candidate: DomainRevision, sourceIds: readonly string[]) {
  return unchangedRevalidationCurrent(repository, candidate) && candidate.inputSnapshot === materialSnapshot(repository, candidate.caseId, sourceIds) &&
    (!revisionChanges(repository, candidate.caseId, candidate.id).length || reviewableRevalidationCandidate(repository, candidate))
}

/** A verifier may finish exact component assurance despite structural package replacement.
 * Evidence changes, explicit challenges and changes to the verification itself still block. */
export function reviewableRevalidationVerification(repository: DomainRepository, verification: DomainRevision) {
  if (verification.kind !== 'verification') return false
  const candidate = repository.revision((verification.value as { candidateRevisionId: string }).candidateRevisionId)
  if (!candidate || candidate.caseId !== verification.caseId || !reviewableRevalidationCandidate(repository, candidate)) return false
  const changes = revisionChanges(repository, candidate.caseId, candidate.id)
  return revisionChanges(repository, verification.caseId, verification.id).every(change =>
    change.rootRevisionId === candidate.id && changes.some(item => item.causeId === change.causeId && item.reason === change.reason))
}
