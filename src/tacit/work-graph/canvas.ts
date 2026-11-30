/** Rebuildable, read-only drawing projection. Every edge comes from an exact stored reference. */
import type { DomainRevision } from '../domain/contracts.ts'
import { caseImpact, revisionDependencies } from '../domain/impact.ts'
import { validateChecks, type ClaimCheck } from '../domain/publication.ts'
import { domainDigest, type DomainRepository } from '../domain/repository.ts'
import type { Citation, Material, Output, Finding } from '../execution/types.ts'
import type { WorkObject } from './contracts.ts'
import type { workGraph } from './repository.ts'

export type GraphView = ReturnType<typeof workGraph>
type CanvasProjection = Pick<GraphView, 'caseId' | 'asOf' | 'historical'> & {
  items: (DomainRevision & Pick<GraphView['items'][number], 'machineVerified' | 'expertConfirmation'>)[]
}
export interface CanvasEvidence extends Citation {
  materialRevisionId: string | null; sourceHash: string | null; locator: string | null; context: string; role: 'support' | 'counter'
}
export interface CanvasRecord {
  id: string; revision: DomainRevision; title: string; kind: 'trace' | 'event' | 'decision' | 'relation' | 'knowledge' | 'material'
  basis: 'material_explicit' | 'inference' | 'unknown' | 'source' | 'vision_model'; uncertainty: string
  evidence: CanvasEvidence[]; machineVerified: boolean; expertConfirmation: boolean
  freshness: 'no_known_change' | 'needs_revalidation' | 'historical_snapshot' | 'historical_revision'
}
export interface CanvasEdge {
  id: string; from: string; to: string; fromTitle: string; toTitle: string; label: string; type: 'business' | 'membership' | 'dependency' | 'citation' | 'provenance'
  record: CanvasRecord
}
export interface WorkCanvas {
  nodes: CanvasRecord[]; edges: CanvasEdge[]; warnings: string[]; caseId: string; asOf: string; historical: boolean
}
const kind = { work_trace: 'trace', work_event: 'event', work_decision: 'decision', work_relation: 'relation', knowledge: 'knowledge', material: 'material' } as const
export const relationLabels: Record<string, string> = { participates: '参与', produces: '产出', depends_on: '依赖', supports: '支持',
  contradicts: '反驳', corrects: '更正', replaces: '替代', verifies: '验证', precedes: '先后（非因果）', possibly_same: '可能同一对象' }
const MAX_NODES = 1000

export function workCanvas(repository: DomainRepository, graph: CanvasProjection): WorkCanvas {
  const revisions = repository.revisions(graph.caseId).filter(r => r.at <= graph.asOf)
  const byId = new Map(revisions.map(r => [r.id, r])), latest = new Map(revisions.map(r => [r.objectId, r]))
  const dependencies = revisionDependencies(revisions)
  const statuses = new Map(graph.items.map(r => [r.id, r]))
  const changed = new Set(graph.historical ? [] : caseImpact(repository, graph.caseId).affected.map(r => r.revisionId))
  const nodes = new Map<string, CanvasRecord>(), edges = new Map<string, CanvasEdge>(), warnings = new Set<string>()
  const records = new Map<string, CanvasRecord>()
  const evidence = (r: DomainRevision): CanvasEvidence[] => {
    const value = r.value as { citations?: Citation[]; counterEvidence?: Citation[]; materialRevisionIds?: string[] }
    return [...(value.citations ?? []).map(c => ({ ...c, role: 'support' as const })),
      ...(value.counterEvidence ?? []).map(c => ({ ...c, role: 'counter' as const }))].map(c => {
      // Never resolve a citation against today's material when its exact version is absent.
      const exactIds = value.materialRevisionIds ?? dependencies.filter(edge => edge.revisionId === r.id).map(edge => edge.dependsOn)
      const source = exactIds.map(id => byId.get(id)).find(s => s?.kind === 'material' && s.objectId === c.sourceId)
      const material = source?.value as Material | undefined, region = material?.regions.find(region => region.id === c.regionId)
      const at = region?.text.indexOf(c.quote) ?? -1
      if (!source || at < 0) warnings.add('有引用缺少可解析的确切材料版本或原文位置，保留缺口，未连接到当前材料替代。')
      const start = Math.max(0, at - 180)
      return { ...c, materialRevisionId: source?.id ?? null, sourceHash: material?.hash ?? null, locator: region?.locator ?? null,
        context: at < 0 ? '' : region!.text.slice(start, Math.min(region!.text.length, Math.max(start + 900, at + c.quote.length))) }
    })
  }
  const record = (r: DomainRevision): CanvasRecord => {
    const old = records.get(r.id); if (old) return old
    const value = r.value as { title?: string; basis?: WorkObject['basis']; kind?: string; uncertainty?: string; warnings?: string[] }, status = statuses.get(r.id)
    let machineVerified = status?.machineVerified ?? false, expertConfirmation = status?.expertConfirmation ?? false
    if (!status && r.kind === 'knowledge') {
      for (const candidate of revisions.filter(c => c.kind === 'candidate' && (c.value as { componentRevisionIds?: string[] }).componentRevisionIds?.includes(r.id))) {
        const check = revisions.filter(c => c.kind === 'verification' && (c.value as { candidateRevisionId: string }).candidateRevisionId === candidate.id).at(-1)
        if (check && check.actor !== candidate.actor && check.inputSnapshot === candidate.inputSnapshot && (check.value as { verdict: string }).verdict === 'supported') {
          try { validateChecks((candidate.value as { output: Output }).output, 'supported', (check.value as { checks: ClaimCheck[] }).checks); machineVerified = true } catch { /* Missing checks remain unverified. */ }
        }
        const review = revisions.filter(c => c.kind === 'review' && c.origin === 'expert' && (c.value as { candidateRevisionId: string }).candidateRevisionId === candidate.id).at(-1)
        const confirmation = review?.value as { decision?: string; expertConfirmation?: boolean; signature?: { assurance?: string } } | undefined
        expertConfirmation ||= confirmation?.decision === 'confirm' && confirmation.expertConfirmation === true && confirmation.signature?.assurance === 'authenticated_local_operator'
      }
    }
    const freshness = graph.historical ? 'historical_snapshot' : changed.has(r.id) ? 'needs_revalidation'
      : latest.get(r.objectId)?.id !== r.id ? 'historical_revision' : 'no_known_change'
    if (freshness === 'needs_revalidation' || freshness === 'historical_revision') { machineVerified = false; expertConfirmation = false }
    const result: CanvasRecord = { id: r.id, revision: r, title: value.title ?? r.objectId, kind: kind[r.kind as keyof typeof kind],
      basis: r.kind === 'material' ? value.kind === 'vision' ? 'vision_model' : 'source' : value.basis ?? (value.kind === 'inference' ? 'inference' : 'unknown'),
      uncertainty: value.uncertainty ?? (r.kind === 'material' ? (value.warnings ?? []).join('；') || '保存的材料不代表已核验业务事实。' : '候选知识，核验和人工确认分别记录。'),
      evidence: evidence(r), machineVerified, expertConfirmation, freshness }
    records.set(r.id, result); return result
  }
  const addNode = (id: string): CanvasRecord | undefined => {
    if (nodes.has(id)) return nodes.get(id)
    const revision = byId.get(id)
    if (!revision || !(revision.kind in kind)) { warnings.add('有关系端点在当前案件和历史时点中不可解析，未补造节点。'); return }
    if (nodes.size >= MAX_NODES) {
      warnings.add(`本页证据子图最多显示 ${MAX_NODES} 个节点，超出的节点及其连线未显示。`)
      return
    }
    const result = record(revision); nodes.set(id, result); return result
  }
  const edge = (from: string, to: string, label: string, type: CanvasEdge['type'], owner: CanvasRecord, id?: string) => {
    const start = addNode(from), end = addNode(to)
    if (!start || !end) return
    const key = id ?? 'edge-' + domainDigest([from, to, type, label])
    edges.set(key, { id: key, from, to, fromTitle: start.title, toTitle: end.title, label, type, record: owner })
  }
  // Exact endpoints first, so paging cannot turn a missing endpoint into a guessed business entity.
  for (const item of graph.items) {
    addNode(item.id)
    if (item.kind === 'work_relation') {
      const value = item.value as Extract<WorkObject, { schema: 'deeptacit.work-relation.v1' }>
      edge(value.fromRevisionId, value.toRevisionId, relationLabels[value.relation] ?? value.relation, 'business', record(item), item.id)
    }
  }
  const graphIds = new Set([...nodes.keys(), ...graph.items.map(r => r.id)])
  for (const revision of latest.values()) {
    if (revision.kind !== 'knowledge') continue
    const refs = (revision.value as Finding).workGraphRevisionIds ?? []
    if (refs.some(id => graphIds.has(id))) {
      const owner = addNode(revision.id); if (!owner) continue
      for (const id of refs) edge(revision.id, id, '依据依赖', 'dependency', owner)
    }
  }
  // Process the bounded closure, including material provenance; never visit a different case.
  const visited = new Set<string>()
  for (const node of nodes.values()) {
    if (visited.has(node.id)) continue
    visited.add(node.id)
    const value = node.revision.value as { traceRevisionId?: string; eventRevisionIds?: string[]; relatedTraceRevisionIds?: string[];
      identityChange?: { previousRevisionIds: string[]; kind: string }; parents?: Material['parents'] }
    if (node.kind === 'event' || node.kind === 'decision') {
      if (value.traceRevisionId) edge(value.traceRevisionId, node.id, '所属轨迹', 'membership', node)
      if (node.kind === 'decision') for (const id of value.eventRevisionIds ?? []) edge(node.id, id, '决策依据', 'dependency', node)
    }
    if (node.kind === 'trace') {
      for (const id of value.relatedTraceRevisionIds ?? []) edge(node.id, id, '已记录关联', 'dependency', node)
      for (const id of value.identityChange?.previousRevisionIds ?? []) edge(node.id, id, value.identityChange!.kind === 'merge' ? '身份合并修订' : '身份拆分修订', 'dependency', node)
    }
    for (const citation of node.evidence) if (citation.materialRevisionId) edge(node.id, citation.materialRevisionId, citation.role === 'counter' ? '反证引用' : '引用原文', 'citation', node)
    if (node.kind === 'material') for (const parent of value.parents ?? []) {
      const original = dependencies.filter(ref => ref.revisionId === node.id && ref.relation === 'derived_source')
        .map(ref => byId.get(ref.dependsOn)).find(r => r?.objectId === parent.sourceId)
      if (original) edge(node.id, original.id, '来源映射', 'provenance', node)
      else warnings.add('部分派生材料缺少记录时可定位的父原件，未用其他版本替代。')
    }
  }
  return { caseId: graph.caseId, asOf: graph.asOf, historical: graph.historical, nodes: [...nodes.values()], edges: [...edges.values()], warnings: [...warnings] }
}
