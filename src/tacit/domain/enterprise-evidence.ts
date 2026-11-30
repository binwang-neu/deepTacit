import type { Runtime } from '../../app/runtime.ts'
import { inScope, type RecordBody, type RecordKind } from '../../enterprise/contracts.ts'
import type { Material } from '../execution/types.ts'
import type { DomainRevision } from './contracts.ts'
import { saveEnterpriseBlob, type EnterpriseGrant } from './enterprise-grants.ts'
import { invalidateDependents } from './impact.ts'
import { domainDigest, type DomainRepository } from './repository.ts'

export interface EnterpriseGap { rootId: string; kind: RecordKind; id: string; matterId: string; sessionId: string }
type RecordIdentity = Pick<RecordBody, 'kind' | 'id'>
export const enterpriseKey = (caseId: string, rootId: string, item: RecordIdentity) => domainDigest([caseId, rootId, item.kind, item.id])
export const enterpriseMeta = <T>(repository: DomainRepository, key: string): T | undefined => {
  const row = repository.store.db.prepare('SELECT value FROM tacit_domain_meta WHERE key=?').get('enterprise:' + key)
  return row ? JSON.parse(String(row.value)) as T : undefined
}
export function setEnterpriseMeta(repository: DomainRepository, key: string, value: unknown) {
  repository.store.db.prepare('INSERT INTO tacit_domain_meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('enterprise:' + key, JSON.stringify(value))
}
export function enterpriseHead(repository: DomainRepository, caseId: string, grant: EnterpriseGrant, item: RecordIdentity) {
  const id = enterpriseMeta<string>(repository, 'head:' + enterpriseKey(caseId, grant.rootId, item))
  return id ? repository.latest(caseId, id) : undefined
}
export function enterpriseGaps(repository: DomainRepository, caseId: string, key?: string) {
  const prefix = 'enterprise-gap-' + (key ? key + '-' : '')
  return repository.revisions(caseId, 'artifact').filter(item => item.objectId.startsWith(prefix))
    .map(item => item.value as EnterpriseGap)
}
export function recordEnterpriseGap(repository: DomainRepository, caseId: string, gap: EnterpriseGap, actor: string) {
  const key = enterpriseKey(caseId, gap.rootId, gap), objectId = 'enterprise-gap-' + key + '-' + domainDigest(gap)
  if (!repository.latest(caseId, objectId)) repository.write({
    key: objectId, caseId, objectId, kind: 'artifact', expectedRevision: 0, inputSnapshot: key, actor, origin: 'agent', value: gap,
  })
}
export function saveEnterpriseRecord(runtime: Runtime, repository: DomainRepository, caseId: string, grant: EnterpriseGrant,
  record: RecordBody, actor: string, allowDispatch: boolean) {
  if (!inScope(grant.scope, record)) throw new Error('返回单据超出授权范围')
  const key = enterpriseKey(caseId, grant.rootId, record), previous = enterpriseHead(repository, caseId, grant, record)
  const prior = previous?.value as Material | undefined
  const oldVersion = prior?.enterprise?.record?.revision ?? 0
  if (record.revision < oldVersion) return { revision: previous!, changed: false }
  const stored = saveEnterpriseBlob(runtime.machine.stateDir, record)
  if (record.revision === oldVersion) {
    if (stored.hash !== prior?.hash) throw new Error('同一单据版本返回不同正文，等待来源核对')
    return { revision: previous!, changed: false }
  }
  const { fields, relations, kind, id, project, version, updatedAt, businessAt, revision: upstreamRevision, attachmentStatus } = record
  const objectId = 'enterprise-record-' + domainDigest([key, stored.hash])
  const material: Material = { ...stored, id: objectId, kind: 'enterprise_record', title: record.title, importedAt: new Date().toISOString(),
    paths: [], parents: [{ sourceId: grant.rootId, locator: 'enterprise:' + kind + ':' + id }],
    regions: [{ id: 'record', locator: 'record', text: [id, project, version, '修订 ' + upstreamRevision].join(' · '), businessTime: businessAt },
      ...fields.map((field, index) => ({ id: 'field-' + index, locator: 'field:' + index, text: field.name + '：' + field.text, businessTime: businessAt })),
      ...relations.map((relation, index) => ({ id: 'relation-' + index, locator: 'relation:' + index, text: relation.type + '：' + relation.id, businessTime: businessAt }))],
    coverage: attachmentStatus === 'none' ? 'complete' : 'partial',
    warnings: attachmentStatus === 'permission_required' ? ['单据附件缺少读取权限'] : attachmentStatus === 'unavailable' ? ['单据附件暂不可用'] : [],
    links: [], attachments: [], images: [], derived: true,
    enterprise: { connector: grant.connector, rootId: grant.rootId, record: { kind, id, project, version, revision: upstreamRevision, updatedAt, relations } } }
  const revision = repository.write({ key: objectId, caseId, objectId, kind: 'material', expectedRevision: 0, inputSnapshot: material.hash,
    origin: 'agent', actor, value: material })
  setEnterpriseMeta(repository, 'head:' + key, objectId)
  if (previous && prior) repository.write({ key: 'supersede:' + objectId, caseId, objectId: previous.objectId, kind: 'material',
    expectedRevision: previous.revision, inputSnapshot: prior.hash, origin: 'agent', actor,
    value: { ...prior, historical: true, supersededBy: [objectId] } })
  const history = repository.revisions(caseId), gaps = enterpriseGaps(repository, caseId, key)
  const missingTargets = history.filter(item => item.kind === 'candidate' && gaps.some(gap => gap.sessionId === item.actor
    && gap.matterId === (item.value as { matterId?: string }).matterId) && repository.latest(caseId, item.objectId)?.id === item.id)
  const affected = invalidateDependents(repository, caseId,
    [...history.filter(item => item.objectId === previous?.objectId && item.id === previous.id), ...missingTargets].map(item => item.id),
    revision.id, previous ? '企业单据有新版本，核对引用的条件和判断' : '已取得此前缺失的企业单据，核对相关结论')
  const affectedIds = new Set([...affected.map(item => item.revisionId), ...missingTargets.map(item => item.id)])
  const targets = history.filter(item => item.kind === 'candidate' && affectedIds.has(item.id) && repository.latest(caseId, item.objectId)?.id === item.id)
  if (allowDispatch) announceEnterpriseRevalidation(repository, caseId, revision.id, targets)
  return { revision, changed: true }
}

function requestRevalidation(repository: DomainRepository, caseId: string, causeId: string, target: DomainRevision, mandateId: string) {
  const value = target.value as { inputSourceIds?: string[] }
  if (!value.inputSourceIds?.length || value.inputSourceIds.some(sourceId => !repository.sourceAllowed(mandateId, sourceId))) return
  const objectId = 'enterprise-recheck-' + domainDigest([target.id, causeId])
  if (repository.latest(caseId, objectId)) return
  repository.write({ key: objectId, caseId, objectId, kind: 'artifact', expectedRevision: 0, inputSnapshot: causeId, origin: 'agent', actor: 'enterprise-source',
    value: { workRequest: { revalidationRevisionId: target.id, continuation: { revalidationSourceIds: value.inputSourceIds } }, enterpriseCauseId: causeId },
    event: { kind: 'investigation.requested', source: 'material', mandateId, actor: 'enterprise-source',
      summary: '授权企业单据已经变化。用 tacit_event 查看定向复核目标，仅复核受影响结果。' } })
}
export function announceEnterpriseRevalidation(repository: DomainRepository, caseId: string, causeId: string, targets: DomainRevision[]) {
  const current = repository.latest(caseId, caseId)?.value as { mandateId?: string } | undefined
  if (!current?.mandateId || !repository.mandate(current.mandateId)?.active) return
  for (const target of targets) requestRevalidation(repository, caseId, causeId, target, current.mandateId)
}
