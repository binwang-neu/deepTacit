import type { Finding, Material } from '../execution/types.ts'
import type { TaskBinding } from './contracts.ts'
import { discoveryCitations } from './discovery.ts'
import { revisionChanges, revisionDependencies } from './impact.ts'
import { knowledgeLifecycle } from './knowledge-lifecycle.ts'
import { caseOutcomes } from './outcomes.ts'
import type { DomainRepository } from './repository.ts'

/** The explicit line inserted by "use this knowledge" in the submitted user goal. */
export function knowledgeReferenceIds(goal: string) {
  return [...new Set([...goal.matchAll(/^[ \t]*引用知识修订[：:][ \t]*(rev-[a-f0-9]{64})[ \t]*$/gm)].map(match => match[1]!))]
}

export function knowledgeReferenceEvidence(repository: DomainRepository, caseId: string, ids: readonly string[]) {
  if (!ids.length) return []
  const revisions = repository.revisions(caseId), byId = new Map(revisions.map(item => [item.id, item]))
  const edges = new Map<string, string[]>()
  for (const edge of revisionDependencies(revisions)) {
    // A prior candidate package may contain unrelated knowledge and material.
    if (edge.relation === 'knowledge_provenance') continue
    const dependencies = edges.get(edge.revisionId) ?? []
    dependencies.push(edge.dependsOn)
    edges.set(edge.revisionId, dependencies)
  }
  return ids.map(revisionId => {
    const revision = byId.get(revisionId)
    if (revision?.kind !== 'knowledge' || knowledgeLifecycle(repository, caseId, revision.objectId).state !== 'active')
      return { revisionId, revision: undefined, sourceIds: [] }
    const finding = revision.value as Finding
    const sources = new Set([...finding.citations, ...finding.counterEvidence ?? [], ...discoveryCitations(finding.discovery)].map(item => item.sourceId))
    const pending = new Set([revisionId])
    for (const id of pending) {
      const dependency = byId.get(id)
      if (dependency?.kind === 'material') sources.add(dependency.objectId)
      else for (const next of edges.get(id) ?? []) pending.add(next)
    }
    return { revisionId, revision, sourceIds: [...sources].sort() }
  })
}

export function currentReferenceSource(repository: DomainRepository, caseId: string, sourceId: string) {
  const material = repository.latest(caseId, sourceId)
  if (material?.kind !== 'material') return false
  const value = material.value as Material
  return !value.historical && !value.supersededBy?.length
}

export function taskKnowledgeReferences(repository: DomainRepository, binding: TaskBinding) {
  const { caseId, mandateId, sourceIds, knowledgeReferenceIds } = binding
  const activeMandateId = (repository.latest(caseId, caseId)?.value as { mandateId?: string } | undefined)?.mandateId
  const inCase = repository.sourceScope(activeMandateId ?? mandateId), inTask = repository.sourceScope(mandateId, sourceIds)
  return knowledgeReferenceEvidence(repository, caseId, knowledgeReferenceIds ?? []).map(({ revisionId, revision, sourceIds }) => {
    if (!revision) return { revisionId, status: 'unavailable' }
    if (!sourceIds.length || sourceIds.some(id => !inCase(id) || !inTask(id) || !currentReferenceSource(repository, caseId, id)))
      return { revisionId, status: 'evidence_unavailable' }
    const finding = revision.value as Finding
    const owner = caseOutcomes(repository, caseId).items.findLast(item =>
      (repository.revision(item.candidateRevisionId)?.value as { componentRevisionIds?: string[] } | undefined)?.componentRevisionIds?.includes(revisionId))
    const verdict = owner?.verification.independent
      ? owner.verification.checks.find(check => check.group === 'knowledge' && check.key === finding.key)?.verdict : undefined
    const current = repository.latest(caseId, revision.objectId)?.id === revisionId
    const assurance = !current || owner?.needsRevalidation || revisionChanges(repository, caseId, revisionId).length ? 'changed'
      : verdict === 'supported' ? 'verified' : verdict ?? 'pending'
    return { revisionId, status: 'available', current, assurance, sourceIds, finding }
  })
}
