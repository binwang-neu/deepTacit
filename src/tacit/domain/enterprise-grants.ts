import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ConnectorId, connectorKinds, connectorLabels, Scope, type Scope as BusinessScope } from '../../enterprise/contracts.ts'
import { activeConnector } from '../../enterprise/client.ts'
import type { Runtime } from '../../app/runtime.ts'
import { bytesHash } from '../ingest/index.ts'
import type { Material } from '../execution/types.ts'
import { assertCaseRunning } from './case-control-state.ts'
import { DomainId } from './contracts.ts'
import { canonical, domainDigest, type DomainRepository } from './repository.ts'

export const enterpriseGrantPrefix = 'enterprise-grant-'
const rootPrefix = 'enterprise-root-'
const Grant = z.object({ schema: z.literal('deeptacit.enterprise-grant.v1'), connector: ConnectorId, scope: Scope,
  active: z.boolean(), observe: z.boolean(), rootId: DomainId }).strict()
export type EnterpriseGrant = z.infer<typeof Grant>
const Base = z.object({ key: DomainId, caseId: DomainId, actor: DomainId })
const Command = z.discriminatedUnion('action', [
  Base.extend({ action: z.literal('grant'), connector: ConnectorId, scope: Scope, observe: z.boolean() }).strict(),
  Base.extend({ action: z.enum(['revoke', 'observe', 'quiet']), rootId: DomainId, expectedRevision: z.number().int().positive() }).strict(),
])
const grantId = (root: string) => enterpriseGrantPrefix + root
export function enterpriseGrant(repository: DomainRepository, caseId: string, rootId: string) {
  const revision = repository.latest(caseId, grantId(rootId))
  if (revision?.kind !== 'artifact' || revision.origin !== 'user') return
  const value = Grant.safeParse(revision.value)
  if (value.success && value.data.rootId === rootId) return { revision, value: value.data }
}
export function enterpriseGrants(repository: DomainRepository, caseId: string) {
  const latest = new Map(repository.revisions(caseId, 'artifact').filter(revision => revision.objectId.startsWith(enterpriseGrantPrefix))
    .map(revision => [revision.objectId, revision]))
  return [...latest.keys()].flatMap(key => {
    const grant = enterpriseGrant(repository, caseId, key.slice(enterpriseGrantPrefix.length))
    return grant ? [grant] : []
  })
}
export function enterpriseSourceReadable(repository: DomainRepository, caseId: string, sourceId: string) {
  if (!sourceId.startsWith('enterprise-')) return true
  const value = repository.latest(caseId, sourceId)?.value as Material | undefined
  const root = value?.enterprise?.rootId
  return !root || enterpriseGrant(repository, caseId, root)?.value.active === true
}
export function saveEnterpriseBlob(stateDir: string, value: unknown) {
  const bytes = canonical(value), hash = bytesHash(bytes), root = join(stateDir, 'blobs')
  const blob = join(root, hash + '.json')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  try { writeFileSync(blob, bytes, { flag: 'wx', mode: 0o600 }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  if (bytesHash(readFileSync(blob)) !== hash) throw new Error('企业单据快照摘要校验失败')
  return { hash, blob }
}
function normalized(scope: BusinessScope): BusinessScope {
  return { ...scope, versions: [...new Set(scope.versions)].sort(), kinds: [...new Set(scope.kinds)].sort(),
    from: new Date(scope.from).toISOString(), to: new Date(scope.to).toISOString() }
}
export function changeEnterpriseGrant(runtime: Runtime, repository: DomainRepository, raw: unknown) {
  const input = Command.parse(raw)
  const current = repository.latest(input.caseId, input.caseId)
  if (current?.kind !== 'case') throw new Error('未找到当前事项')
  return repository.toolWrite(input.caseId, 'enterprise-scope:' + input.key, input, () => {
    const common = { caseId: input.caseId, origin: 'user' as const, actor: input.actor }
    if (input.action !== 'grant') {
      const old = enterpriseGrant(repository, input.caseId, input.rootId)
      if (!old?.value.active || old.revision.revision !== input.expectedRevision) throw new Error('企业来源授权已变化，请刷新')
      const value = { ...old.value, active: input.action !== 'revoke', observe: input.action === 'observe' }
      return repository.write({ ...common, key: input.key, kind: 'artifact', objectId: old.revision.objectId,
        expectedRevision: input.expectedRevision, inputSnapshot: domainDigest(value), value })
    }
    assertCaseRunning(repository, input.caseId)
    const mandate = (current.value as { mandateId?: string }).mandateId
    if (mandate && !repository.mandate(mandate)?.active) throw new Error('事项授权已撤销')
    if (!activeConnector(runtime, input.connector)) throw new Error('请先在运行管理启用对应来源插件')
    if (input.scope.kinds.some(kind => !(connectorKinds[input.connector] as readonly string[]).includes(kind))) throw new Error('来源不包含所选单据类型')
    const scope = normalized(input.scope)
    if (enterpriseGrants(repository, input.caseId).some(grant => grant.value.active && grant.value.connector === input.connector
      && domainDigest(grant.value.scope) === domainDigest(scope))) throw new Error('本事项已授权相同范围')
    const rootId = rootPrefix + domainDigest([input.caseId, input.key])
    const value: EnterpriseGrant = { schema: 'deeptacit.enterprise-grant.v1', connector: input.connector, scope, rootId, active: true, observe: input.observe }
    const title = connectorLabels[input.connector] + ' · ' + scope.project + ' · ' + scope.versions.join('、')
    const material: Material = { ...saveEnterpriseBlob(runtime.machine.stateDir, { connector: input.connector, scope }),
      id: rootId, title, importedAt: new Date().toISOString(), kind: 'enterprise_scope', paths: [], parents: [],
      regions: [], coverage: 'complete', warnings: [], links: [], attachments: [], images: [],
      enterprise: { connector: input.connector, rootId } }
    repository.write({ ...common, key: 'root:' + input.key, kind: 'material', objectId: rootId, expectedRevision: 0, inputSnapshot: material.hash, value: material })
    return repository.write({ ...common, key: input.key, kind: 'artifact', objectId: grantId(rootId),
      expectedRevision: 0, inputSnapshot: domainDigest(value), value })
  })
}
