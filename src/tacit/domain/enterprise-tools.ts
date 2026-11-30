import { z } from 'zod'
import type { Runtime } from '../../app/runtime.ts'
import { tool } from '../../app/tools/tool.ts'
import { callEnterprise, activeConnector } from '../../enterprise/client.ts'
import { Code, IndexEntry, RecordKind, ReadResult, SearchResult, inScope, type RecordKind as Kind } from '../../enterprise/contracts.ts'
import { safeText } from '../data-policy.ts'
import type { Material } from '../execution/types.ts'
import type { DomainToolContext } from './contracts.ts'
import { DomainId } from './contracts.ts'
import { enterpriseMeta, recordEnterpriseGap, saveEnterpriseRecord, setEnterpriseMeta } from './enterprise-evidence.ts'
import { enterpriseGrant, enterpriseGrants, type EnterpriseGrant } from './enterprise-grants.ts'
import { domainDigest, type DomainRepository } from './repository.ts'

const label = (item: z.infer<typeof IndexEntry>) => ({ kind: item.kind, project: item.project, version: item.version,
  title: safeText(item.title), businessAt: item.businessAt })
interface SearchReference { rootId: string; item: z.infer<typeof IndexEntry> }
export function enterpriseTools(runtime: Runtime, repository: DomainRepository, sessionId: string) {
  const context = () => {
    const binding = repository.context(sessionId, 'enterprise-read', 'read')
    if (binding.role !== 'investigator') throw new Error('此任务仅可核读已保存原件')
    return binding
  }
  const scopeAllowed = (binding: DomainToolContext, rootId: string) =>
    repository.sourceAllowed(binding.mandateId, rootId, new Set(), binding.sourceIds)
  const scoped = (binding: DomainToolContext) => enterpriseGrants(repository, binding.caseId)
    .filter(({ value }) => value.active && scopeAllowed(binding, value.rootId))
  function start(binding: DomainToolContext, rootId: string, kind: Kind) {
    const selected = enterpriseGrant(repository, binding.caseId, rootId)
    if (!selected?.value.active || !scopeAllowed(binding, rootId) || !selected.value.scope.kinds.includes(kind))
      throw new Error('单据类型或来源超出本轮调查授权')
    if (!activeConnector(runtime, selected.value.connector)) throw new Error('当前企业来源离线')
    repository.store.atomic(() => {
      const key = 'budget:' + binding.ticketId, used = enterpriseMeta<number>(repository, key) ?? 0
      if (used >= 20) throw new Error('本轮已达到企业来源读取上限，保留进度并报告余下缺口')
      setEnterpriseMeta(repository, key, used + 1)
    })
    return selected
  }
  function current(binding: DomainToolContext, rootId: string, grantRevisionId: string) {
    const now = context(), selected = enterpriseGrant(repository, now.caseId, rootId)
    if (now.assignmentId !== binding.assignmentId || selected?.revision.id !== grantRevisionId || !selected.value.active
      || !scopeAllowed(now, rootId) || !activeConnector(runtime, selected.value.connector)) throw new Error('调查或授权已变化，本次结果未保存')
  }
  function audit(binding: DomainToolContext, grant: EnterpriseGrant, action: string, state: string, detail: object) {
    const value = { schema: 'deeptacit.enterprise-read.v1', rootId: grant.rootId, connector: grant.connector, action, state, ...detail }
    const objectId = 'enterprise-audit-' + domainDigest([binding.assignmentId, value])
    if (!repository.latest(binding.caseId, objectId)) repository.write({ key: objectId, caseId: binding.caseId, objectId, kind: 'artifact',
      expectedRevision: 0, inputSnapshot: binding.inputSnapshot, actor: sessionId, origin: 'agent', value })
  }
  async function read(binding: DomainToolContext, rootId: string, kind: Kind, id: string, signal: AbortSignal,
    reference: { parent?: string; version: string }) {
    const selected = start(binding, rootId, kind), grant = selected.value
    const raw = await callEnterprise(runtime, grant.connector, 'records_read', { scope: grant.scope, kind, id }, signal)
    const result = ReadResult.parse(raw)
    return repository.store.atomic(() => {
      current(binding, rootId, selected.revision.id)
      const record = result.record
      if (record && (!inScope(grant.scope, record) || record.id !== id || record.kind !== kind || record.version !== reference.version))
        throw new Error('返回单据不匹配当前项目、版本或关联')
      if (!record) {
        if (result.state === 'not_found') recordEnterpriseGap(repository, binding.caseId,
          { rootId, kind, id, matterId: binding.matterId, sessionId }, sessionId)
        audit(binding, grant, 'read', result.state, { id, kind, ...reference })
        return { state: result.state }
      }
      const { revision } = saveEnterpriseRecord(runtime, repository, binding.caseId, grant, record, sessionId, false)
      const material = revision.value as Material
      audit(binding, grant, 'read', 'saved', { id, kind, ...reference, materialRevisionId: revision.id })
      return { state: 'saved', materialId: material.id, revisionId: revision.id, attachmentStatus: record.attachmentStatus,
        relations: (material.enterprise?.record?.relations ?? []).map(relation => ({ ...relation })), nextAction: 'Use tacit_read on field regions before citing.' }
    })
  }
  return [
    tool({ name: 'tacit_enterprise_sources', description: 'List the authorized OA and ERP source scopes for this task. Discover enterprise records when they can resolve the business question.',
      schema: z.object({}).strict(), execute: async () => scoped(context()).map(({ value }) => ({ ...value, online: !!activeConnector(runtime, value.connector) })) }),
    tool({ name: 'tacit_enterprise_search', description: 'Find approved enterprise records by source, record kind and optional business identifier or title. Returned references are navigation only.',
      schema: z.object({ rootId: DomainId, kind: RecordKind, query: z.string().trim().max(100).optional(), cursor: z.number().int().nonnegative().max(10000).default(0) }).strict(),
      execute: async ({ rootId, kind, query, cursor }, signal) => {
        const binding = context(), selected = start(binding, rootId, kind), grant = selected.value
        const raw = await callEnterprise(runtime, grant.connector, 'records_search', { scope: grant.scope, kind, query, cursor }, signal)
        const response = SearchResult.parse(raw && typeof raw === 'object' && !('items' in raw) ? { ...raw, items: [], nextCursor: null } : raw)
        if (response.items.some(entry => entry.kind !== kind || !inScope(grant.scope, entry)) || response.nextCursor !== null && response.nextCursor <= cursor)
          throw new Error('搜索结果超出授权范围或游标无效')
        return repository.store.atomic(() => {
          current(binding, rootId, selected.revision.id)
          audit(binding, grant, 'search', response.state, { kind, query: query ? safeText(query) : undefined, count: response.items.length })
          return { state: response.state, nextCursor: response.nextCursor, items: response.items.map(item => {
            const ref = domainDigest([binding.ticketId, rootId, item])
            setEnterpriseMeta(repository, 'ref:' + binding.ticketId + ':' + ref, { rootId, item } satisfies SearchReference)
            return { ...label(item), id: item.id, ref }
          }) }
        })
      } }),
    tool({ name: 'tacit_enterprise_record', description: 'Save the exact enterprise record behind a reference returned by this task search. Then read the saved material through tacit_read.',
      schema: z.object({ ref: DomainId }).strict(), execute: async ({ ref }, signal) => {
        const binding = context(), selected = enterpriseMeta<SearchReference>(repository, 'ref:' + binding.ticketId + ':' + ref)
        if (!selected) throw new Error('请先在本轮调查中搜索这张单据')
        return read(binding, selected.rootId, selected.item.kind, selected.item.id, signal, { version: selected.item.version })
      } }),
    tool({ name: 'tacit_enterprise_follow', description: 'Follow an explicit relation from a saved and read enterprise record into a separately authorized source. Missing exact records remain gaps.',
      schema: z.object({ sourceId: DomainId, rootId: DomainId, kind: RecordKind, id: Code }).strict(),
      execute: async ({ sourceId, rootId, kind, id }, signal) => {
        const binding = context(), source = repository.latest(binding.caseId, sourceId)?.value as Material | undefined
        const record = source?.enterprise?.record
        if (!record || !scopeAllowed(binding, sourceId)) throw new Error('关联原件不在当前调查范围')
        const position = record.relations.findIndex(item => item.kind === kind && item.id === id)
        const region = source!.regions.find(item => item.id === 'relation-' + position)
        if (!region || !repository.hasRead(binding, sourceId, region.locator, domainDigest(region.text))) throw new Error('请用 tacit_read 核读确切关联片段')
        const target = scoped(binding).find(item => item.value.rootId === rootId)?.value
        if (!target || target.scope.project !== record.project || !target.scope.versions.includes(record.version)) throw new Error('关联单据需要单独的同项目、同版本授权')
        return read(binding, rootId, kind, id, signal, { parent: sourceId, version: record.version })
      } }),
  ]
}
