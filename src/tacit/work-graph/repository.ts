/** Work graph persistence is part of the original candidate transaction, never a task runtime. */
import { z } from 'zod'
import type { DomainRevision, DomainToolContext } from '../domain/contracts.ts'
import { domainDigest, type DomainRepository } from '../domain/repository.ts'
import { caseImpact, revisionChanges, revisionDependencies } from '../domain/impact.ts'
import { validateChecks } from '../domain/publication.ts'
import { citationEvidence } from '../domain/evidence.ts'
import { caseMaterials } from '../domain/materials.ts'
import type { Finding, Material, Output } from '../execution/types.ts'
import { WORK_KINDS, graphItems, type WorkGraphProposal, type WorkKind, type WorkObject, type WorkTrace } from './contracts.ts'

export function isWorkKind(kind: string): kind is WorkKind { return (WORK_KINDS as readonly string[]).includes(kind) }
export function workReferences(value: WorkObject): string[] {
  switch (value.schema) {
    case 'deeptacit.work-trace.v1': return [...value.relatedTraceRevisionIds, ...value.identityChange?.previousRevisionIds ?? []]
    case 'deeptacit.work-event.v1': return [value.traceRevisionId]
    case 'deeptacit.work-decision.v1': return [value.traceRevisionId, ...value.eventRevisionIds]
    case 'deeptacit.work-relation.v1': return [value.fromRevisionId, value.toRevisionId]
  }
}

/** Inspect the exact closure; a readable endpoint cannot launder an unauthorized dependency. */
export function graphRevisionAllowed(repository: DomainRepository, revision: DomainRevision, binding: Pick<DomainToolContext, 'caseId' | 'mandateId' | 'sourceIds'>): boolean {
  const edges = revisionDependencies(repository.revisions(binding.caseId)), seen = new Set<string>()
  const visit = (item: DomainRevision): boolean => {
    if (item.caseId !== binding.caseId) return false
    if (seen.has(item.id)) return true
    seen.add(item.id)
    if (item.kind === 'material') return repository.sourceAllowed(binding.mandateId, item.objectId, new Set(), binding.sourceIds)
    if (!isWorkKind(item.kind) && item.kind !== 'knowledge') return false
    const value = item.value as WorkObject & { materialRevisionIds?: string[]; workGraphRevisionIds?: string[] }
    const references = [...edges.filter(edge => edge.revisionId === item.id).map(edge => edge.dependsOn),
      ...(value.materialRevisionIds ?? []), ...(isWorkKind(item.kind) ? workReferences(value) : value.workGraphRevisionIds ?? [])]
    return references.every(id => { const target = repository.revision(id); return !!target && visit(target) })
  }
  return visit(revision)
}

/** Caller must already have validated actual Session reads of every citation. */
export function persistWorkGraph(repository: DomainRepository, binding: DomainToolContext, key: string, graph: WorkGraphProposal | undefined) {
  const aliases = new Map<string, DomainRevision>(), revisions: DomainRevision[] = []
  if (!graph) return { revisions, resolve: (id: string) => resolve(id) }
  const entries = [
    ...graph.traces.map(value => ({ kind: 'work_trace' as const, value })),
    ...graph.events.map(value => ({ kind: 'work_event' as const, value })),
    ...graph.decisions.map(value => ({ kind: 'work_decision' as const, value })),
    ...graph.relations.map(value => ({ kind: 'work_relation' as const, value })),
  ]
  if (new Set(entries.map(entry => entry.value.key)).size !== entries.length) throw new Error('Graph keys must be unique across all work kinds')
  for (const { kind, value: proposal } of entries) {
    const { expectedRevision, ...raw } = proposal
    const value: WorkObject = { ...raw }
    const reference = (id: string, kinds: string[], historical = false) => {
      const item = resolve(id, historical)
      if (!kinds.includes(item.kind)) throw new Error('Graph reference has the wrong object kind')
      return item
    }
    if (value.basis === 'material_explicit' && !value.citations.length) throw new Error('Explicit graph facts require original evidence')
    if (value.basis === 'inference' && !value.citations.length) throw new Error('Graph inference requires evidence and explicit uncertainty')
    const materialRevisionIds = [...new Set(value.citations.map(citation => {
      const source = repository.latest(binding.caseId, citation.sourceId)
      if (!source || source.kind !== 'material' || !repository.sourceAllowed(binding.mandateId, source.objectId, new Set(), binding.sourceIds))
        throw new Error('Graph citation outside authorized material scope')
      citationEvidence(citation, { sources: [source.value as Material] })
      return source.id
    }))].sort()
    if (value.schema === 'deeptacit.work-trace.v1') {
      value.relatedTraceRevisionIds = value.relatedTraceRevisionIds.map(id => reference(id, ['work_trace']).id)
      if (value.identityChange) {
        const previous = value.identityChange.previousRevisionIds.map(id => reference(id, ['work_trace'], true))
        if (new Set(previous.map(item => item.objectId)).size !== previous.length || value.identityChange.kind === 'merge' && previous.length < 2)
          throw new Error('Identity merge needs distinct prior business objects')
        value.identityChange.previousRevisionIds = previous.map(item => item.id)
      }
      for (const [field, scopeField] of [['project', 'project'], ['stage', 'stage'], ['batch', 'batch'], ['inspectionBatch', 'inspectionBatch'],
        ['acceptanceRound', 'acceptanceRound'], ['sopVersion', 'sopVersion']] as const)
        if (value.identity[field] && value.scope[scopeField] && value.identity[field] !== value.scope[scopeField]) throw new Error('Business identity conflicts with its scope')
      if (Object.values(value.identity).some(item => item === null) && !value.identityGaps.length)
        throw new Error('Unknown business identity must retain its gaps')
    }
    if ('traceRevisionId' in value) {
      const trace = reference(value.traceRevisionId, ['work_trace']), scope = (trace.value as WorkTrace).scope
      value.traceRevisionId = trace.id
      for (const field of ['process', 'product', 'stage', 'batch', 'sopVersion', 'project', 'inspectionBatch', 'acceptanceRound'] as const)
        if (scope[field] && value.scope[field] && scope[field] !== value.scope[field]) {
          const group = kind === 'work_event' ? 'events' : 'decisions'
          const index = graph[group].findIndex(item => item.key === value.key)
          throw new Error('Work item scope differs from its business trace. ' + JSON.stringify({
            path: '/output/workGraph/' + group + '/' + index + '/scope/' + field, itemKey: value.key,
            traceKey: (trace.value as WorkTrace).key, field, traceValue: scope[field], itemValue: value.scope[field],
            correction: '根据原件核对归属，仅修正该对象的scope或traceRevisionId；不同业务范围应保留独立轨迹，不把事实改成一致。',
          }))
        }
      if (value.schema === 'deeptacit.work-event.v1') {
        const acceptance = ['acceptance_started', 'participants_selected', 'record_created', 'records_merged', 'disposition'].includes(value.eventType)
        if (acceptance !== ((trace.value as WorkTrace).traceType === 'acceptance_instance'))
          throw new Error('Requirement discussion cannot become an actual acceptance record: event "' + value.key + '" (' + value.eventType
            + ') is bound to trace "' + (trace.value as WorkTrace).key + '" (' + (trace.value as WorkTrace).traceType
            + '). Correct the event/trace semantics from the original evidence; do not relabel discussion as actual execution.')
        if (value.outcome === 'passed' || value.outcome === 'failed') {
          if (value.eventType !== 'business_retest' && value.eventType !== 'disposition') throw new Error('Implementation reports are not business acceptance')
          if (value.basis !== 'material_explicit') throw new Error('A passed or failed outcome needs explicit evidence')
        }
      } else {
        value.eventRevisionIds = value.eventRevisionIds.map(id => {
          const event = reference(id, ['work_event'])
          if ((event.value as { traceRevisionId: string }).traceRevisionId !== trace.id) throw new Error('Decision uses events from another business trace')
          return event.id
        })
      }
    }
    if (value.schema === 'deeptacit.work-relation.v1') {
      value.fromRevisionId = reference(value.fromRevisionId, [...WORK_KINDS, 'knowledge']).id
      value.toRevisionId = reference(value.toRevisionId, [...WORK_KINDS, 'knowledge'], ['contradicts', 'corrects', 'replaces', 'precedes', 'possibly_same'].includes(value.relation)).id
      if (value.fromRevisionId === value.toRevisionId) throw new Error('Self relations are not evidence of work')
      if (value.relation === 'possibly_same' && value.basis !== 'inference') throw new Error('Possible identity is an inference, never an automatic merge')
    }
    const objectId = 'work-' + domainDigest([binding.matterId, kind, value.key])
    const revision = repository.write({ key: 'work:' + key + ':' + value.key, caseId: binding.caseId, objectId, kind,
      expectedRevision, inputSnapshot: domainDigest([materialRevisionIds, workReferences(value)]), actor: binding.sessionId, origin: 'agent',
      value: { ...value, materialRevisionIds } })
    aliases.set(value.key, revision); revisions.push(revision)
  }
  return { revisions, resolve: (id: string) => resolve(id) }

  function resolve(id: string, historical = false): DomainRevision {
    const item = aliases.get(id) ?? repository.revision(id)
    if (!item || item.caseId !== binding.caseId || !graphRevisionAllowed(repository, item, binding)) throw new Error('Unknown or unauthorized exact work revision')
    if (!historical && (repository.latest(binding.caseId, item.objectId)?.id !== item.id || revisionChanges(repository, binding.caseId, item.id).length))
      throw new Error('Graph reference is stale; rebuild from current evidence')
    return item
  }
}

export function bindKnowledgeGraph(finding: Finding, resolve: (id: string) => DomainRevision): Finding {
  if (!finding.workGraphRevisionIds?.length) {
    if (finding.rule) throw new Error('Structured work rules require a source work trace or decision')
    return finding
  }
  const dependencies = finding.workGraphRevisionIds.map(id => resolve(id))
  if (dependencies.some(item => !isWorkKind(item.kind))) throw new Error('Knowledge graph references must be exact work revisions')
  if (dependencies.some(item => (item.value as WorkObject).basis !== 'material_explicit') && finding.kind !== 'inference')
    throw new Error('Unknown or inferred work context cannot become an explicit rule')
  return { ...finding, workGraphRevisionIds: [...new Set(dependencies.map(item => item.id))].sort() }
}

export const WorkGraphQuerySchema = z.object({ trace: z.string().min(1).max(200).optional(), object: z.string().min(1).max(200).optional(),
  asOf: z.string().datetime({ offset: true }).optional(), source: z.string().min(1).max(200).optional(),
  relation: z.string().max(40).optional(), offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(100).default(30),
}).strict()

/** Read-only, revision-bound projection. asOf is the knowledge recording time, not inferred business validity. */
export function workGraph(repository: DomainRepository, caseId: string, raw: unknown = {}, binding?: Pick<DomainToolContext, 'caseId' | 'mandateId' | 'sourceIds'>) {
  const query = WorkGraphQuerySchema.parse(raw)
  if (repository.latest(caseId, caseId)?.kind !== 'case' || binding && binding.caseId !== caseId) throw new Error('Unknown authorized case')
  const all = repository.revisions(caseId), asOf = query.asOf ? new Date(query.asOf).toISOString() : new Date().toISOString()
  const known = new Map(all.filter(item => item.at <= asOf).map(item => [item.id, item]))
  const latest = new Map([...known.values()].filter(item => isWorkKind(item.kind)).map(item => [item.objectId, item]))
  const changed = new Set(!query.asOf ? caseImpact(repository, caseId).affected.map(item => item.revisionId) : [])
  const traces = new Set([...known.values()].filter(item => item.kind === 'work_trace' && (!query.trace || item.id === query.trace || item.objectId === query.trace)).map(item => item.id))
  const visible = (item: DomainRevision) => !binding || graphRevisionAllowed(repository, item, binding)
  const matchesTrace = (item: DomainRevision): boolean => {
    if (!query.trace) return true
    if (item.kind === 'work_trace') return traces.has(item.id)
    const value = item.value as WorkObject
    if ('traceRevisionId' in value) return traces.has(value.traceRevisionId)
    if (value.schema === 'deeptacit.work-relation.v1') return [value.fromRevisionId, value.toRevisionId].some(id => {
      const endpoint = known.get(id), target = endpoint?.value as WorkObject | undefined
      return traces.has(id) || !!target && 'traceRevisionId' in target && traces.has(target.traceRevisionId)
    })
    return false
  }
  const items = [...latest.values()].filter(item => visible(item) && matchesTrace(item)
    && (!query.object || item.objectId === query.object || item.id === query.object)
    && (!query.source || (item.value as WorkObject).citations.some(citation => citation.sourceId === query.source))
    && (!query.relation || (item.value as { relation?: string }).relation === query.relation))
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  const page = items.slice(query.offset, query.offset + query.limit)
  const referenced = new Map<string, DomainRevision>()
  for (const item of page) for (const id of workReferences(item.value as WorkObject)) {
    const ref = known.get(id)
    if (ref && visible(ref)) referenced.set(id, ref)
  }
  const candidateFor = (id: string) => [...known.values()].filter(item => item.kind === 'candidate'
    && (item.value as { graphRevisionIds?: string[] }).graphRevisionIds?.includes(id))
  return { schema: 'deeptacit.work-graph-view.v1', caseId, asOf, historical: !!query.asOf, total: items.length,
    digest: domainDigest(items.map(item => [item.id, item.digest])),
    nextOffset: query.offset + query.limit < items.length ? query.offset + query.limit : null,
    items: page.map(item => {
      const candidates = candidateFor(item.id)
      const verified = candidates.some(candidate => {
        const check = [...known.values()].filter(revision => revision.kind === 'verification'
          && (revision.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id).at(-1)
        if (!check || check.actor === candidate.actor || check.inputSnapshot !== candidate.inputSnapshot
          || (check.value as { verdict?: string }).verdict !== 'supported') return false
        try { validateChecks((candidate.value as { output: Output }).output, 'supported', (check.value as { checks: import('../domain/publication.ts').ClaimCheck[] }).checks); return true } catch { return false }
      })
      const value = item.value as WorkObject & { materialRevisionIds?: string[] }
      const evidence = value.citations.map(citation => {
        const source = (value.materialRevisionIds ?? []).map(id => known.get(id)).find(source => source?.objectId === citation.sourceId)
        const material = source?.value as Material | undefined, region = material?.regions.find(region => region.id === citation.regionId)
        return { ...citation, materialRevisionId: source?.id ?? null, sourceHash: material?.hash ?? null, locator: region?.locator ?? null }
      })
      return { ...item, evidence, freshness: query.asOf ? 'historical_snapshot' : changed.has(item.id) ? 'needs_revalidation' : 'no_known_change',
        independentVerificationRecorded: verified, machineVerified: verified && !changed.has(item.id), expertConfirmation: !changed.has(item.id) && candidates.some(candidate => {
          const review = [...known.values()].filter(review => review.kind === 'review' && review.origin === 'expert'
            && (review.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id).at(-1)
          const confirmation = review?.value as { expertConfirmation?: boolean; signature?: { assurance?: string } } | undefined
          return confirmation?.expertConfirmation === true && confirmation.signature?.assurance === 'authenticated_local_operator'
        }),
        candidateRevisionIds: candidates.map(candidate => candidate.id) }
    }), references: [...referenced.values()].map(item => ({ ...item, value: item.kind === 'material' ? { ...(item.value as Material), blob: undefined } : item.value })),
    gaps: items.filter(item => item.kind === 'work_trace').flatMap(item => (item.value as WorkTrace).identityGaps.map(reason => ({ revisionId: item.id, reason }))),
    conflicts: items.filter(item => item.kind === 'work_relation' && ['contradicts', 'corrects', 'replaces'].includes((item.value as { relation: string }).relation))
      .map(item => ({ revisionId: item.id, ...(item.value as WorkObject) })),
  }
}

/** Stable semantic comparison ignores the CAS value, which is a command precondition. */
export function graphOutputDigest(output: Output) {
  return domainDigest({ ...output, ...(output.workGraph ? { workGraph: { ...output.workGraph,
    traces: output.workGraph.traces.map(({ expectedRevision: _, ...item }) => item),
    events: output.workGraph.events.map(({ expectedRevision: _, ...item }) => item),
    decisions: output.workGraph.decisions.map(({ expectedRevision: _, ...item }) => item),
    relations: output.workGraph.relations.map(({ expectedRevision: _, ...item }) => item),
  } } : {}) })
}
