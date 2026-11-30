import { discoveryCitations } from './discovery.ts'
import { readProjection } from './read-projection.ts'
/** Exact revision dependencies and change impact. This projection never creates or advances tasks. */
import type { DomainRevision } from './contracts.ts'
import type { Material, Citation, Output, Finding } from '../execution/types.ts'
import { domainDigest, type DomainRepository } from './repository.ts'

export interface Dependency { revisionId: string; dependsOn: string; relation: string; propagates?: false }
export interface ChangeSeed { revisionId: string; causeId: string; reason: string }
export interface Impact extends ChangeSeed { rootRevisionId: string; path: string[] }
export const ARCHIVE_CONTENT_DISCOVERED = '已从原 ZIP 取得包内正文，需复核引用该附件或原消息的判断'
type CandidateValue = { matterId?: string; componentRevisionIds?: string[]; evidence?: Citation[]; output?: Output }

/** A history index locates the original message. Refreshing the index does not edit that message. */
function feishuConversationLocator(material: Material, parent: Material['parents'][number], source?: Material): boolean {
  if (!source?.remote || !material.remote) return false
  const message = material.remote, index = source.remote
  return message.provider === 'feishu' && index.provider === 'feishu'
    && message.chatId === index.chatId && parent.locator === 'message:' + message.messageId
    && material.paths.includes('feishu://' + message.chatId + '/' + message.messageId)
    && source.paths.includes('feishu-chat://' + index.chatId)
}

/** Source references resolve at creation time, never to a newer revision of the same material. */
export function revisionDependencies(revisions: readonly DomainRevision[]): Dependency[] {
  const known = new Map(revisions.map(revision => [revision.id, revision])), materials = new Map<string, DomainRevision>()
  const priorKnowledge = new Map<string, { componentId: string; candidateId: string }>(), edges = new Map<string, Dependency>()
  const add = (revisionId: string, dependsOn: string | undefined, relation: string, propagates = true) => {
    if (!dependsOn || revisionId === dependsOn || !known.has(revisionId) || known.get(revisionId)!.caseId !== known.get(dependsOn)?.caseId) return
    edges.set(JSON.stringify([revisionId, dependsOn, relation]), { revisionId, dependsOn, relation, ...!propagates ? { propagates: false as const } : {} })
  }
  const sourceKey = (caseId: string, sourceId: string) => JSON.stringify([caseId, sourceId])
  const cite = (revision: DomainRevision, citations: readonly Citation[] = [], relation = 'evidence', propagates = true) => {
    for (const citation of citations) {
      const source = materials.get(sourceKey(revision.caseId, citation.sourceId)), value = source?.value as Material | undefined
      // Explicit historical contrasts retain provenance without making a new correction rely on obsolete rules.
      add(revision.id, source?.id, relation, propagates || !value?.supersededBy?.length)
    }
  }
  for (const revision of revisions) {
    const value = revision.value as Record<string, unknown>
    if (!value || typeof value !== 'object') continue
    if (revision.kind === 'material') {
      const material = revision.value as Material
      for (const parent of material.parents ?? []) {
        const source = materials.get(sourceKey(revision.caseId, parent.sourceId))
        add(revision.id, source?.id, 'derived_source', !feishuConversationLocator(material, parent, source?.value as Material | undefined))
      }
      materials.set(sourceKey(revision.caseId, revision.objectId), revision)
    }
    if (['matter', 'knowledge', 'artifact', 'question'].includes(revision.kind)) {
      const item = value as unknown as { citations?: Citation[]; counterEvidence?: Citation[]; answer?: { citations: Citation[] } }
      cite(revision, item.citations, revision.kind === 'question' && item.answer ? 'question_context' : 'evidence', !(revision.kind === 'question' && item.answer))
      cite(revision, item.counterEvidence, 'counter_evidence', false)
      if (revision.kind === 'knowledge') {
        const discovery = (revision.value as Finding).discovery
        for (const ref of discovery?.evidenceVersions ?? []) add(revision.id, ref.materialRevisionId, 'reasoning_evidence')
        cite(revision, discoveryCitations(discovery), 'reasoning_evidence')
      }
      cite(revision, item.answer?.citations)
      for (const id of (value.workGraphRevisionIds as string[] | undefined) ?? []) add(revision.id, id, 'work_context')
    }
    if (['work_trace', 'work_event', 'work_decision', 'work_relation'].includes(revision.kind)) {
      for (const id of (value.materialRevisionIds as string[] | undefined) ?? []) add(revision.id, id, 'work_evidence')
      add(revision.id, value.traceRevisionId as string | undefined, 'work_trace')
      for (const id of (value.eventRevisionIds as string[] | undefined) ?? []) add(revision.id, id, 'decision_event')
      for (const id of (value.relatedTraceRevisionIds as string[] | undefined) ?? []) add(revision.id, id, 'related_trace', false)
      for (const id of ((value.identityChange as { previousRevisionIds?: string[] } | undefined)?.previousRevisionIds ?? [])) add(revision.id, id, 'identity_history', false)
      // A correction preserves the challenged endpoint as provenance, not a supporting dependency.
      const challenge = ['contradicts', 'corrects', 'replaces', 'possibly_same', 'precedes'].includes(String(value.relation))
      add(revision.id, value.fromRevisionId as string | undefined, 'work_relation_from')
      add(revision.id, value.toRevisionId as string | undefined, 'work_relation_to', !challenge)
    }
    if (revision.kind === 'candidate') {
      for (const id of (value.graphRevisionIds as string[] | undefined) ?? []) add(revision.id, id, 'work_graph_component')
      const candidate = value as CandidateValue
      const components = (candidate.componentRevisionIds ?? []).flatMap(id => {
        const component = known.get(id)
        if (!component || component.caseId !== revision.caseId) return []
        add(revision.id, id, 'component')
        return [component]
      })
      // Older candidates can lack some components; never silently drop their stored evidence.
      if (!candidate.output) cite(revision, candidate.evidence)
      else for (const [group, kind] of [['matters', 'matter'], ['knowledge', 'knowledge'], ['artifacts', 'artifact'], ['questions', 'question']] as const)
        for (const item of candidate.output[group] ?? []) {
          if (components.some(component => component.kind === kind && (component.value as { key: string }).key === item.key
            && (kind !== 'knowledge' || domainDigest((component.value as Finding).scope ?? null) === domainDigest((item as Finding).scope ?? null)))) continue
          const answer = 'answer' in item ? item.answer : undefined
          cite(revision, item.citations, group === 'questions' && answer ? 'question_context' : 'evidence', !(group === 'questions' && answer))
          if ('counterEvidence' in item) { cite(revision, item.counterEvidence, 'counter_evidence', false); cite(revision, discoveryCitations(item.discovery), 'reasoning_evidence') }
          if (answer) cite(revision, answer.citations)
        }
      cite(revision, candidate.output?.investigationResolution?.citations)
      const knowledge = components.filter(component => component.kind === 'knowledge')
      const identity = (key: string, scope: unknown) => domainDigest([revision.caseId, candidate.matterId, key, scope])
      for (const component of knowledge) {
        const finding = component.value as Finding
        if (finding.relation !== 'supports' || !finding.relatedKey) continue
        const target = knowledge.find(item => item.id !== component.id && (item.value as Finding).key === finding.relatedKey
          && domainDigest((item.value as Finding).scope ?? null) === domainDigest(finding.scope ?? null))
        // A challenge/correction is not a supporting dependency on the challenged statement.
        const prior = !target && priorKnowledge.get(identity(finding.relatedKey, finding.scope))
        add(component.id, target?.id ?? (prior ? prior.componentId : undefined), 'knowledge_support')
        if (prior && prior.componentId !== component.id) add(component.id, prior.candidateId, 'knowledge_provenance')
      }
      for (const component of components.filter(component => component.kind === 'artifact' || component.kind === 'question'))
        for (const key of (component.value as { findingKeys?: string[] }).findingKeys ?? [])
          for (const finding of knowledge.filter(item => (item.value as Finding).key === key)) add(component.id, finding.id, 'finding_use')
      for (const component of knowledge) {
        const finding = component.value as Finding
        priorKnowledge.set(identity(finding.key, finding.scope), { componentId: component.id, candidateId: revision.id })
      }
    }
    if (['skill_request', 'skill_spec', 'skill_capability_bundle', 'skill_change_set', 'skill_candidate', 'skill_registry_entry'].includes(revision.kind)) {
      for (const id of (value.knowledgeRevisionIds as string[] | undefined) ?? []) add(revision.id, id, 'skill_knowledge')
      add(revision.id, value.requestRevisionId as string | undefined, 'skill_request')
      add(revision.id, value.sourceSpecRevisionId as string | undefined, 'skill_spec')
      add(revision.id, value.specRevisionId as string | undefined, 'skill_spec')
      add(revision.id, value.capabilityBundleRevisionId as string | undefined, 'skill_capability_bundle')
      // The old bundle is the immutable comparison baseline, never support for the replacement's rules.
      add(revision.id, value.fromCapabilityBundleRevisionId as string | undefined, 'skill_capability_bundle', false)
      add(revision.id, value.toCapabilityBundleRevisionId as string | undefined, 'skill_capability_bundle')
      add(revision.id, value.changeSetRevisionId as string | undefined, 'skill_change_set')
      add(revision.id, value.candidateRevisionId as string | undefined, 'skill_candidate')
      add(revision.id, value.evaluationSuiteRevisionId as string | undefined, 'skill_suite')
      add(revision.id, value.previousRegistryRevisionId as string | undefined, 'previous_registry_entry', false)
    }
    if (['skill_trial_request', 'skill_trial', 'skill_check_request', 'skill_check', 'skill_check_draft', 'skill_suite', 'skill_judgment_request', 'skill_judgment'].includes(revision.kind)) {
      for (const item of (value.workContext as { revisions?: { revisionId: string }[] } | undefined)?.revisions ?? []) add(revision.id, item.revisionId, 'trial_work_context')
      add(revision.id, value.candidateRevisionId as string | undefined, 'skill_candidate')
      add(revision.id, value.requestRevisionId as string | undefined, 'skill_task_request')
      add(revision.id, value.suiteRevisionId as string | undefined, 'skill_suite')
      add(revision.id, value.loadedTrialRevisionId as string | undefined, 'skill_loaded_trial')
      add(revision.id, value.baselineTrialRevisionId as string | undefined, 'skill_baseline_trial')
      add(revision.id, (value.evaluation as { suiteRevisionId?: string } | undefined)?.suiteRevisionId, 'skill_suite')
    }
    if (revision.kind === 'work_pilot_review') {
      add(revision.id, value.candidateRevisionId as string | undefined, 'skill_candidate')
      for (const id of (value.dependencies as string[] | undefined) ?? []) add(revision.id, id, 'business_acceptance_evidence')
    }
    if (revision.kind === 'source_observation_review') {
      const review = value as { sourceRevisionId?: string; reassessmentOfRevisionId?: string;
        assessment?: { relatedRevisionIds?: string[]; evidenceRevisionIds?: string[] }; acquisition?: { materialRevisionIds?: string[] } }
      add(revision.id, review.sourceRevisionId, 'observation_message')
      add(revision.id, review.reassessmentOfRevisionId, 'observation_reassessment', false)
      for (const id of review.assessment?.evidenceRevisionIds ?? []) add(revision.id, id, 'observation_evidence')
      for (const id of review.acquisition?.materialRevisionIds ?? []) add(revision.id, id, 'observation_acquisition')
      // Related objects are an investigator's search hypothesis, not an accepted dependency or invalidation.
      for (const id of review.assessment?.relatedRevisionIds ?? []) add(revision.id, id, 'observation_related_candidate', false)
    }
    if (revision.kind === 'skill_registry_entry') add(revision.id, value.pilotReviewRevisionId as string | undefined, 'pilot_review')
    if (revision.kind === 'skill_check') {
      add(revision.id, value.checkpointRevisionId as string | undefined, 'skill_check_checkpoint')
      for (const check of [...(value.checks as { citations: { materialRevisionId: string }[] }[] | undefined) ?? [],
        ...(value.procedureChecks as { citations: { materialRevisionId: string }[] }[] | undefined) ?? [],
        ...(value.gapChecks as { citations: { materialRevisionId: string }[] }[] | undefined) ?? []])
        for (const citation of check.citations) add(revision.id, citation.materialRevisionId, 'skill_check_evidence')
      for (const citation of (value.reasoningEvidence as { materialRevisionId: string }[] | undefined) ?? []) add(revision.id, citation.materialRevisionId, 'skill_reasoning_evidence')
    }
    if (revision.kind === 'verification' || revision.kind === 'publication' || revision.kind === 'review')
      add(revision.id, value.candidateRevisionId as string | undefined, 'candidate')
    if (revision.kind === 'verification') cite(revision, value.citations as Citation[] | undefined)
    if (revision.kind === 'publication') add(revision.id, value.verificationRevisionId as string | undefined, 'verification')
    if (revision.kind === 'answer') add(revision.id, value.materialRevisionId as string | undefined, 'answer_original')
  }
  return [...edges.values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
}

/** Breadth-first traversal yields one deterministic shortest explanation per cause and target. */
export function traceImpact(dependencies: readonly Dependency[], seeds: readonly ChangeSeed[], follows?: (impact: Impact, next: string) => boolean): Impact[] {
  const dependents = new Map<string, string[]>()
  for (const edge of dependencies) {
    if (edge.propagates === false) continue
    const list = dependents.get(edge.dependsOn) ?? []
    if (!list.includes(edge.revisionId)) list.push(edge.revisionId)
    dependents.set(edge.dependsOn, list)
  }
  for (const list of dependents.values()) list.sort()
  const queue: Impact[] = seeds.map(seed => ({ ...seed, rootRevisionId: seed.revisionId, path: [seed.revisionId] }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  const found = new Map<string, Impact>()
  for (let index = 0; index < queue.length; index++) {
    const item = queue[index]!, key = JSON.stringify([item.causeId, item.revisionId])
    if (found.has(key)) continue
    found.set(key, item)
    for (const next of dependents.get(item.revisionId) ?? []) if (!follows || follows(item, next))
      queue.push({ ...item, revisionId: next, path: [...item.path, next] })
  }
  return [...found.values()]
}

const impactCache = new WeakMap<DomainRepository, { version: string; cases: Map<string, ReturnType<typeof calculateCaseImpact>> }>()

export function caseImpact(repository: DomainRepository, caseId: string) {
  return readProjection(repository, JSON.stringify(['impact', caseId]), () => {
    const db = repository.store.db
    // Both local tables are append-only. Unrelated ticket and model ledger
    // updates need not invalidate this evidence projection. Never cache a savepoint.
    if (db.isTransaction) return calculateCaseImpact(repository, caseId)
    const heads = db.prepare('SELECT (SELECT max(rowid) FROM tacit_revision) AS revisions, (SELECT max(rowid) FROM tacit_invalidation) AS invalidations').get()!
    const version = JSON.stringify([heads.revisions, heads.invalidations, db.prepare('PRAGMA data_version').get()!.data_version])
    let entry = impactCache.get(repository)
    if (entry?.version !== version) {
      entry = { version, cases: new Map() }
      impactCache.set(repository, entry)
    }
    const existing = entry.cases.get(caseId)
    if (existing) return existing
    const projection = calculateCaseImpact(repository, caseId)
    if (entry.cases.size >= 3) entry.cases.delete(entry.cases.keys().next().value!)
    entry.cases.set(caseId, projection)
    return projection
  })
}

function calculateCaseImpact(repository: DomainRepository, caseId: string) {
  const revisions = repository.revisions(caseId), known = new Map(revisions.map(revision => [revision.id, revision]))
  const dependencies = revisionDependencies(revisions), seeds: ChangeSeed[] = [], archiveSeeds: ChangeSeed[] = []
  const rows = repository.store.db.prepare('SELECT revision_id,cause_id,value FROM tacit_invalidation WHERE revision_id IN (SELECT id FROM tacit_revision WHERE case_id=?)').all(caseId)
  for (const row of rows) {
    const value = JSON.parse(String(row.value)) as { reason?: string; rootRevisionId?: string }
    const seed = { revisionId: value.rootRevisionId && known.has(value.rootRevisionId) ? value.rootRevisionId : String(row.revision_id),
      causeId: String(row.cause_id), reason: value.reason ?? 'Evidence or context changed' }
    // Existing archive repairs use this durable reason. Their byte-identical
    // originals can support new work, while earlier conclusions stay invalid.
    if (seed.reason === ARCHIVE_CONTENT_DISCOVERED && known.get(seed.revisionId)?.kind === 'material' && known.get(seed.causeId)?.kind === 'case')
      archiveSeeds.push(seed)
    else seeds.push(seed)
  }
  // Earlier releases did not always persist downstream invalidations. Derive them without rewriting history.
  const byObject = new Map<string, DomainRevision[]>(), owners = new Map<string, Set<string>>()
  for (const revision of revisions) {
    const history = byObject.get(revision.objectId) ?? []
    history.push(revision); byObject.set(revision.objectId, history)
    if (revision.kind !== 'candidate') continue
    const candidate = revision.value as CandidateValue
    if (!candidate.matterId) continue
    for (const id of candidate.componentRevisionIds ?? []) {
      const matters = owners.get(id) ?? new Set<string>()
      matters.add(candidate.matterId); owners.set(id, matters)
    }
  }
  const latest = new Map([...byObject].map(([id, history]) => [id, history.at(-1)!]))
  for (const current of latest.values()) if (current.kind === 'material' && (current.value as Material).supersededBy?.length)
    for (const revision of byObject.get(current.objectId)!)
      seeds.push({ revisionId: revision.id, causeId: current.id, reason: '原件已有新版本，引用旧快照的结论需要复核' })
  // Exact references cannot acquire a newer OCR/link/knowledge revision by following an object alias.
  const comparableMaterial = (material: Material) => ({
    ...material,
    blob: undefined,
    parents: (material.parents ?? []).flatMap(parent => {
      const source = latest.get(parent.sourceId)?.value as Material | undefined
      if (feishuConversationLocator(material, parent, source)) return []
      const remote = source?.remote
      // Relinking the same official message through another local record does not
      // change this material. Real parent-content changes still propagate via edges.
      if (remote?.provider === 'feishu' && material.remote?.chatId === remote.chatId &&
        parent.locator === 'message:' + remote.messageId)
        return [{ ...parent, sourceId: 'feishu:' + remote.chatId + ':' + remote.messageId }]
      return [parent]
    }),
  })
  for (const current of latest.values()) if (['work_pilot_review', 'work_trace', 'work_event', 'work_decision', 'work_relation', 'material', 'knowledge', 'skill_request', 'skill_spec', 'skill_capability_bundle', 'skill_change_set', 'skill_candidate'].includes(current.kind) && current.revision > 1) {
    const material = current.kind === 'material' ? current.value as Material : undefined
    const extraction = material && domainDigest(comparableMaterial(material))
    let sameExtraction = !!material
    for (const revision of byObject.get(current.objectId)!.slice(0, -1).reverse()) {
      if (material && sameExtraction) {
        const prior = revision.value as Material
        // Skip only a contiguous suffix whose content and provenance match. An
        // intervening evidence change must still affect earlier dependencies.
        sameExtraction = revision.inputSnapshot === current.inputSnapshot &&
          domainDigest(comparableMaterial({ ...prior, parserVersion: material.parserVersion })) === extraction
        if (sameExtraction) continue
      }
      // Republishing parser metadata for the same ZIP must not invalidate the
      // unchanged bytes of an entry with a provenance edge to the earlier ZIP.
      const destination = material?.kind === 'zip' && !material.supersededBy?.length && (revision.value as Material).hash === material.hash ? archiveSeeds : seeds
      destination.push({ revisionId: revision.id, causeId: current.id, reason: '依赖对象已有新修订，引用旧版本的技能或结论需要复核' })
    }
  }
  for (const current of latest.values()) if (current.kind === 'candidate' && current.revision > 1)
    for (const revision of byObject.get(current.objectId)!.slice(0, -1))
      seeds.push({ revisionId: revision.id, causeId: current.id, reason: '候选已有较新修订，原发布不能作为当前结论' })
  for (const current of latest.values()) if (current.kind === 'work_trace') {
    const change = (current.value as { identityChange?: { previousRevisionIds: string[] } }).identityChange
    for (const id of change?.previousRevisionIds ?? []) if (known.get(id)?.kind === 'work_trace')
      seeds.push({ revisionId: id, causeId: current.id, reason: '业务身份已合并或拆分，旧身份关联的结论需要复核' })
  }
  // Compatibility for reviews recorded before component invalidation was added.
  // Later confirmation never silently clears the challenged immutable revision.
  for (const review of revisions.filter(item => item.kind === 'review')) {
    const value = review.value as { decision?: string; candidateRevisionId?: string; reason?: string }
    if (!['reject', 'needs_evidence', 'adjust_scope'].includes(value.decision ?? '')) continue
    const candidate = known.get(value.candidateRevisionId ?? '')
    if (candidate?.kind !== 'candidate') continue
    const components = candidate.value as { componentRevisionIds?: string[]; graphRevisionIds?: string[] }
    for (const id of [candidate.id, ...components.componentRevisionIds ?? [], ...components.graphRevisionIds ?? []])
      if (known.has(id)) seeds.push({ revisionId: id, causeId: review.id, reason: '人工审阅要求复核：' + value.decision + '；' + (value.reason ?? '') })
  }
  const affected = traceImpact(dependencies, seeds)
  if (archiveSeeds.length) {
    const order = new Map(revisions.map((revision, index) => [revision.id, index]))
    const strongImpacts = new Set(affected.map(change => JSON.stringify([change.causeId, change.revisionId])))
    // Once the path reaches an old conclusion, later work that relies on that
    // conclusion still inherits its invalidation. Only raw evidence reuse is exempt.
    for (const change of traceImpact(dependencies, archiveSeeds, (impact, next) => {
      if (known.get(impact.revisionId)?.kind !== 'material') return true
      // A byte-identical archive's catalog update does not change derived originals.
      // The audited discovery event and changes to an entry's own content still propagate.
      if (known.get(impact.causeId)?.kind === 'material' && known.get(next)?.kind === 'material') return false
      return order.get(next)! < order.get(impact.causeId)!
    })) {
      if (!strongImpacts.has(JSON.stringify([change.causeId, change.revisionId]))) affected.push(change)
    }
  }
  const nodes = revisions.map(revision => {
    const value = revision.value as { title?: string; question?: string }
    return { revisionId: revision.id, objectId: revision.objectId, kind: revision.kind, revision: revision.revision,
      title: value?.title ?? value?.question ?? revision.objectId }
  })
  const affectedIds = new Set(affected.map(item => item.revisionId))
  return { caseId, dependencies, affected, nodes, objects: [...latest.values()].filter(revision => revision.kind !== 'material').map(revision => {
    const value = revision.value as { matterId?: string; title?: string; question?: string; candidateRevisionId?: string }
    const candidate = value.candidateRevisionId ? known.get(value.candidateRevisionId) : undefined
    const matterIds = [...new Set([value.matterId, ...owners.get(revision.id) ?? [],
      (candidate?.value as CandidateValue | undefined)?.matterId].filter((id): id is string => !!id))].sort()
    return { revisionId: revision.id, objectId: revision.objectId, kind: revision.kind, matterIds,
      ...(matterIds.length === 1 ? { matterId: matterIds[0] } : {}), title: value.title ?? value.question,
      status: affectedIds.has(revision.id) ? 'needs_revalidation' as const : 'no_known_change' as const }
  }) }
}

/** Called inside the same domain transaction as the change. No event is emitted by invalidation itself. */
export function invalidateDependents(repository: DomainRepository, caseId: string, revisionIds: readonly string[], causeId: string, reason: string) {
  repository.assertWritable()
  const revisions = repository.revisions(caseId), known = new Set(revisions.map(revision => revision.id))
  if (!known.has(causeId) || revisionIds.some(id => !known.has(id))) throw new Error('Impact must reference revisions in the same case')
  const affected = traceImpact(revisionDependencies(revisions), revisionIds.map(revisionId => ({ revisionId, causeId, reason })))
  for (const item of affected) repository.store.db.prepare('INSERT OR IGNORE INTO tacit_invalidation VALUES(?,?,?)').run(item.revisionId, causeId,
    JSON.stringify({ status: 'needs_revalidation', reason, rootRevisionId: item.rootRevisionId, path: item.path }))
  return affected
}

export function revisionChanges(repository: DomainRepository, caseId: string, revisionId: string): Impact[] {
  return caseImpact(repository, caseId).affected.filter(item => item.revisionId === revisionId)
}

/** Combines exact dependency impact with non-authoritative semantic candidates from one observation assessment. */
export function observationRevisionImpact(repository: DomainRepository, caseId: string, reviewRevisionId: string) {
  const revisions = repository.revisions(caseId), known = new Map(revisions.map(item => [item.id, item]))
  const review = known.get(reviewRevisionId)
  if (review?.kind !== 'source_observation_review') throw new Error('Unknown observation review in this case')
  const value = review.value as { sourceRevisionId?: string; assessment?: { changeKind?: string; relatedRevisionIds?: string[]; evidenceRevisionIds?: string[] } }
  const assessment = value.assessment ?? {}
  const evidence = [...new Set([value.sourceRevisionId, ...assessment.evidenceRevisionIds ?? []].filter((item): item is string => !!item && known.has(item)))]
  const exact = traceImpact(revisionDependencies(revisions), evidence.map(revisionId => ({ revisionId, causeId: review.id,
    reason: '持续来源取得了新证据，仅复核沿确切依赖可达的知识与 Skill' })))
  const related = [...new Set(assessment.relatedRevisionIds ?? [])].filter(id => known.has(id)).map(revisionId => ({
    revisionId, kind: known.get(revisionId)!.kind, reason: '消息分类提出的关联候选；须由调查与独立核验确认，不能自动改写知识', authoritative: false as const }))
  return { schema: 'deeptacit.observation-impact.v1' as const, reviewRevisionId, changeKind: assessment.changeKind ?? 'undetermined',
    exactAffected: exact, semanticCandidates: related,
    newKnowledgeCandidate: assessment.changeKind === 'new_knowledge' || (!exact.some(item => known.get(item.revisionId)?.kind === 'knowledge')
      && ['correction', 'counterexample', 'support', 'undetermined'].includes(assessment.changeKind ?? 'undetermined')) }
}
