/** Derived current knowledge and dependency views; immutable candidates and review history remain authoritative. */
import { entityIdentity } from './understanding.ts'
import { atomicClaims, currentClaimCheck } from './quality.ts'
import { verificationIndex } from './verification-context.ts'
import { digest } from '../model.ts'
import type { Run, Review, Citation, Scope } from './types.ts'
export interface Dependency { from: string; to: string; relation: 'evidence' | 'supports' | 'corrects' | 'contradicts' | 'replaces' | 'uses' }
export function dependencies(run: Run): Dependency[] {
  const edges: Dependency[] = []
  for (const source of run.sources) {
    for (const region of source.regions) edges.push({ from: 'material:' + source.id, to: 'region:' + source.id + '/' + region.id, relation: 'evidence' })
    for (const parent of source.parents) edges.push({ from: 'material:' + parent.sourceId, to: 'material:' + source.id, relation: 'evidence' })
  }
  const evidence = (citations: Citation[], to: string) => citations.forEach(c => edges.push({ from: 'region:' + c.sourceId + '/' + c.regionId, to, relation: 'evidence' }))
  for (const k of run.knowledge ?? []) {
    evidence([...k.citations, ...k.counterEvidence], 'knowledge:' + k.key)
    if (k.relatedKey) edges.push({ from: 'knowledge:' + k.relatedKey, to: 'knowledge:' + k.key, relation: k.relation === 'new' ? 'uses' : k.relation })
  }
  for (const field of ['artifacts', 'questions'] as const) for (const item of run.output?.[field] ?? []) {
    const to = (field === 'artifacts' ? 'artifact:' : 'question:') + item.key
    evidence(item.citations, to)
    if ('answer' in item && item.answer) evidence(item.answer.citations, to)
    for (const key of item.findingKeys) edges.push({ from: 'knowledge:' + key, to, relation: 'uses' })
  }
  return edges
}
export function reviewTarget(run: Run, targetId: string): unknown {
  const knowledge = run.knowledge?.find(k => k.id === targetId)
  if (knowledge) return knowledge
  const artifacts = run.output?.artifacts ?? [], questions = run.output?.questions ?? []
  const item = targetId.startsWith('artifact:') ? artifacts.find(a => 'artifact:' + a.key === targetId)
    : targetId.startsWith('question:') ? questions.find(q => 'question:' + q.key === targetId)
      : [...artifacts, ...questions].filter(v => v.key === targetId).length === 1 ? [...artifacts, ...questions].find(v => v.key === targetId) : undefined
  // A dependent object's review binds both its own contents and the precise knowledge versions it uses.
  if (item) return { item, knowledgeVersions: item.findingKeys.map(key => run.knowledge?.find(k => k.key === key)?.id ?? key).sort() }
}
export function currentKnowledge(run: Run, reviews: Review[]) {
  const checkIndex = verificationIndex(run)
  const staleSource = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false
    seen.add(id)
    const source = run.sources.find(s => s.id === id)
    return Boolean(source?.supersededBy?.length || source?.parents.length && source.parents.every(p => staleSource(p.sourceId, new Set(seen))))
  }
  const latest = (id: string) => reviews.filter(r => (r.targetId === id || /^(artifact|question):/.test(id) && r.targetId === id.slice(id.indexOf(':') + 1))
    && r.expectedDigest === digest(reviewTarget(run, id))).at(-1)
  const superseded = new Set((run.knowledge ?? []).filter(k => k.relation === 'replaces' && k.relatedKey && latest(k.id)?.decision === 'confirm').map(k => k.relatedKey))
  const conflicts = new Set((run.knowledge ?? []).filter(k => k.relation === 'contradicts' && k.relatedKey).flatMap(k => [k.key, k.relatedKey]))
  const knowledge = (run.knowledge ?? []).map(k => {
    const review = latest(k.id)
    const staleEvidence = [...k.citations, ...k.counterEvidence].some(c => staleSource(c.sourceId))
    const status = staleEvidence ? 'needs_revalidation' : superseded.has(k.key) ? 'superseded'
      : review?.decision === 'reject' ? 'rejected' : review?.decision === 'needs_evidence' ? 'needs_evidence'
        : conflicts.has(k.key) ? 'conflicted' : review?.decision === 'confirm' ? 'confirmed_local'
          : review?.decision === 'adjust_scope' ? 'scope_adjusted' : 'candidate'
    return { key: k.key, revisionId: k.id, entityId: k.entityId, status, scope: review?.scope ?? k.scope, reviewId: review?.id,
      sourceLocated: k.citations.every(c => run.sources.some(s => s.id === c.sourceId && s.regions.some(r => r.id === c.regionId && r.text.includes(c.quote)))),
      semanticSupport: review?.decision === 'confirm' ? 'reviewed_local' : 'pending', businessValidity: status === 'confirmed_local' ? 'confirmed_local' : 'pending',
      observedBusinessTimes: [...new Set(k.citations.flatMap(c => run.sources.find(s => s.id === c.sourceId)?.regions.find(r => r.id === c.regionId)?.businessTime ?? []))],
      effectivePeriod: 'unknown',
      automatedEvidenceChecks: atomicClaims({ matters: [], knowledge: [k], artifacts: [], questions: [], limitations: ['核验视图'] }).map(c => ({ claimId: c.id, verdict: currentClaimCheck(run, c, checkIndex)?.verdict ?? 'not_assessed' })) }
  })
  const views = (field: 'artifacts' | 'questions') => (run.output?.[field] ?? []).map(item => {
    const review = latest((field === 'artifacts' ? 'artifact:' : 'question:') + item.key), affected = (field === 'artifacts' ? run.diff?.affectedArtifacts : run.diff?.affectedQuestions)?.includes(item.key)
    const invalidDependency = item.findingKeys.some(key => knowledge.some(k => k.key === key && ['rejected', 'needs_revalidation', 'superseded', 'conflicted', 'needs_evidence'].includes(k.status)))
    return { key: item.key, status: invalidDependency ? 'needs_recheck' : review?.decision === 'reject' ? 'rejected'
      : review?.decision === 'confirm' ? 'answer' in item && item.answer ? 'answered_local' : 'confirmed_local' : affected ? 'needs_review' : field === 'questions' ? 'open' : 'draft',
      affected: Boolean(affected), reviewId: review?.id }
  })
  const entities = new Map<string, { id: string; scope: Scope }>()
  for (const k of knowledge) {
    const id = 'business-object-' + digest([run.project, run.caseId, entityIdentity(k.scope, run.knowledge!.find(v => v.key === k.key)!.citations)])
    entities.set(id, { id, scope: k.scope })
  }
  return { knowledge, artifacts: views('artifacts'), questions: views('questions'), entities: [...entities.values()], dependencies: dependencies(run), identityAssurance: 'local_self_attribution' }
}
export function propagateImpact(run: Run, parent?: Run): void {
  if (!run.diff || !parent) return
  const dirty = new Set([...run.diff.changed, ...run.diff.added].map(key => 'knowledge:' + key))
  for (const source of run.sources) if (source.supersededBy?.length) dirty.add('material:' + source.id)
  const edges = dependencies(run)
  let size = -1
  while (size !== dirty.size) {
    size = dirty.size
    for (const edge of edges) if (dirty.has(edge.from)) dirty.add(edge.to)
  }
  for (const [prefix, field] of [['artifact:', 'affectedArtifacts'], ['question:', 'affectedQuestions']] as const)
    run.diff[field] = [...new Set([...run.diff[field], ...[...dirty].filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length))])]
}
