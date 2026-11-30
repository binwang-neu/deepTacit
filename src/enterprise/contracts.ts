import { z } from 'zod'

export const connectorIds = ['enterprise-oa', 'enterprise-erp'] as const
export const ConnectorId = z.enum(connectorIds)
export type ConnectorId = z.infer<typeof ConnectorId>
export const recordKinds = ['approval', 'purchase_order', 'receipt', 'inspection'] as const
export const RecordKind = z.enum(recordKinds)
export type RecordKind = z.infer<typeof RecordKind>
export const connectorKinds = { 'enterprise-oa': ['approval'], 'enterprise-erp': ['purchase_order', 'receipt', 'inspection'] } as const satisfies Record<ConnectorId, readonly RecordKind[]>
export const connectorLabels = { 'enterprise-oa': 'OA 审批（模拟）', 'enterprise-erp': 'ERP 单据（模拟）' } as const
export const recordLabels = { approval: '审批', purchase_order: '采购单', receipt: '到货单', inspection: '质检单' } as const
export const Code = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/)
export const DateTime = z.iso.datetime({ offset: true })
export const Scope = z.object({
  project: Code, versions: z.array(Code).min(1).max(10), kinds: z.array(RecordKind).min(1).max(recordKinds.length),
  from: DateTime, to: DateTime,
}).strict().refine(scope => Date.parse(scope.from) <= Date.parse(scope.to), '时间范围无效')
export type Scope = z.infer<typeof Scope>
export const Scenario = z.enum(['baseline', 'quality_arrived'])
export const Config = z.object({ scenario: Scenario.default('baseline') }).strict()
export const IndexEntry = z.object({
  kind: RecordKind, id: Code, project: Code, version: Code, title: z.string().trim().min(1).max(160), businessAt: DateTime,
}).strict()
export const Relation = z.object({ kind: RecordKind, id: Code, type: z.enum(['purchase', 'receipt', 'inspection']) }).strict()
export const RecordBody = IndexEntry.extend({
  revision: z.number().int().positive(), updatedAt: DateTime,
  fields: z.array(z.object({ name: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(8000) }).strict()).min(1).max(32),
  relations: z.array(Relation).max(25),
  attachmentStatus: z.enum(['none', 'permission_required', 'unavailable']).default('none'),
}).strict()
export type RecordBody = z.infer<typeof RecordBody>
export const State = z.enum(['ok', 'not_found', 'permission_required', 'unavailable', 'rate_limited'])
export const SearchInput = z.object({ scope: Scope, kind: RecordKind, query: z.string().max(100).optional(), cursor: z.number().int().nonnegative().max(10000).default(0) }).strict()
export const ReadInput = z.object({ scope: Scope, kind: RecordKind, id: Code }).strict()
export const ChangesInput = z.object({ scope: Scope, cursor: z.number().int().nonnegative().default(0) }).strict()
export const SearchResult = z.object({ state: State, items: z.array(IndexEntry).max(25), nextCursor: z.number().int().positive().max(10000).nullable() }).strict()
export const ReadResult = z.object({ state: State, record: RecordBody.optional() }).strict().refine(value => (value.state === 'ok') === !!value.record)
export const ChangesResult = z.object({
  state: State, items: z.array(IndexEntry.extend({ eventId: Code, position: z.number().int().positive() }).strict()).max(25),
  nextCursor: z.number().int().nonnegative(),
}).strict()
export const mcpTools = ['records_search', 'records_read', 'records_changes'] as const
export interface EnterpriseConnector { contract: 1; entry: string; lifetime: AbortSignal }

export function inScope(scope: Scope, record: Pick<z.infer<typeof IndexEntry>, 'project' | 'version' | 'kind' | 'businessAt'>) {
  const date = Date.parse(record.businessAt)
  return scope.project === record.project && scope.versions.includes(record.version) && scope.kinds.includes(record.kind)
    && date >= Date.parse(scope.from) && date <= Date.parse(scope.to)
}
