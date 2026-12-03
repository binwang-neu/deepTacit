import type { Finding, Material, Output } from '../execution/types.ts'
import type { DomainRevision, TaskBinding } from './contracts.ts'
import { discoveryCitations } from './discovery.ts'
import { revisionChanges, revisionDependencies } from './impact.ts'
import { knowledgeLifecycle } from './knowledge-lifecycle.ts'
import { caseOutcomes } from './outcomes.ts'
import type { ClaimCheck } from './publication.ts'
import type { DomainRepository } from './repository.ts'

export type TaskReferences = Pick<TaskBinding, 'knowledgeReferenceIds' | 'reportReferenceIds'>

export function reportComparisonMatter(revision?: DomainRevision) {
  if (revision?.kind === 'case') return (revision.value as { workRequest?: { comparisonMatterId?: string } }).workRequest?.comparisonMatterId
}

export function taskReferenceIds(goal: string, field: 'knowledgeReferenceIds' | 'reportReferenceIds') {
  const pattern = field === 'knowledgeReferenceIds' ? /^[ \t]*引用知识修订[：:][ \t]*(rev-[a-f0-9]{64})[ \t]*$/gm
    : /^[ \t]*引用报告修订[：:][ \t]*(rev-[a-f0-9]{64})[ \t]*$/gm
  return [...new Set([...goal.matchAll(pattern)].map(match => match[1]!))]
}

function reportPublication(revisions: readonly DomainRevision[], byId: ReadonlyMap<string, DomainRevision>, revision: DomainRevision) {
  const report = revision.value as Output['artifacts'][number]
  if (report.kind !== 'report_draft') return
  for (const published of revisions) {
    if (published.kind !== 'publication') continue
    const value = published.value as { status?: string; candidateRevisionId: string; verificationRevisionId: string }
    if (value.status !== 'machine_verified') continue
    const candidate = byId.get(value.candidateRevisionId), verification = byId.get(value.verificationRevisionId)
    if (candidate?.kind !== 'candidate' || verification?.kind !== 'verification'
      || [published, verification, revision].some(item => item.inputSnapshot !== candidate.inputSnapshot)
      || candidate.actor === verification.actor
      || !(candidate.value as { componentRevisionIds?: string[] }).componentRevisionIds?.includes(revision.id)) continue
    const review = verification.value as { candidateRevisionId?: string; verdict?: string; checks?: ClaimCheck[] }
    if (review.candidateRevisionId === candidate.id && review.verdict === 'supported'
      && review.checks?.some(check => check.group === 'artifacts' && check.key === report.key && check.verdict === 'supported'))
      return { candidateRevisionId: candidate.id, publicationRevisionId: published.id, verificationRevisionId: verification.id }
  }
}

export function taskReferenceEvidence(repository: DomainRepository, caseId: string, references: TaskReferences) {
  const entries = [...(references.knowledgeReferenceIds ?? []).map(id => ({ id, kind: 'knowledge' as const })),
    ...(references.reportReferenceIds ?? []).map(id => ({ id, kind: 'artifact' as const }))]
  if (!entries.length) return []
  const revisions = repository.revisions(caseId), byId = new Map(revisions.map(item => [item.id, item]))
  const edges = new Map<string, string[]>()
  for (const edge of revisionDependencies(revisions)) {
    // A prior candidate package may contain unrelated knowledge and material.
    if (edge.relation === 'knowledge_provenance') continue
    const dependencies = edges.get(edge.revisionId) ?? []
    dependencies.push(edge.dependsOn)
    edges.set(edge.revisionId, dependencies)
  }
  return entries.map(({ id: revisionId, kind }) => {
    const revision = byId.get(revisionId)
    const unavailable = { revisionId, revision: undefined, sourceIds: [], publication: undefined }
    if (revision?.kind !== kind) return unavailable
    const publication = kind === 'artifact' ? reportPublication(revisions, byId, revision) : undefined
    if (kind === 'artifact' ? !publication : knowledgeLifecycle(repository, caseId, revision.objectId).state !== 'active') return unavailable
    const item = revision.value as Finding | Output['artifacts'][number]
    const citations = item.citations.concat('discovery' in item ? discoveryCitations(item.discovery) : [], 'counterEvidence' in item ? item.counterEvidence : [])
    const sources = new Set(citations.map(item => item.sourceId))
    const pending = new Set([revisionId])
    for (const id of pending) {
      const dependency = byId.get(id)
      if (dependency?.kind === 'material') sources.add(dependency.objectId)
      else for (const next of edges.get(id) ?? []) pending.add(next)
    }
    return { revisionId, revision, sourceIds: [...sources].sort(), publication }
  })
}

export function currentReferenceSource(repository: DomainRepository, caseId: string, sourceId: string) {
  const material = repository.latest(caseId, sourceId)
  if (material?.kind !== 'material') return false
  const value = material.value as Material
  return !value.historical && !value.supersededBy?.length
}

export function taskReferences(repository: DomainRepository, binding: TaskBinding) {
  const { caseId, mandateId, sourceIds } = binding
  const activeMandateId = (repository.latest(caseId, caseId)?.value as { mandateId?: string } | undefined)?.mandateId
  const inCase = repository.sourceScope(activeMandateId ?? mandateId), inTask = repository.sourceScope(mandateId, sourceIds)
  return taskReferenceEvidence(repository, caseId, binding).map(({ revisionId, revision, sourceIds, publication }) => {
    if (!revision) return { revisionId, status: 'unavailable' }
    if (!sourceIds.length || sourceIds.some(id => !inCase(id) || !inTask(id) || !currentReferenceSource(repository, caseId, id)))
      return { revisionId, status: 'evidence_unavailable' }
    if (publication) return { revisionId, status: 'available', assurance: 'verified_at_publication', ...publication,
      sourceIds, report: revision.value as Output['artifacts'][number] }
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
