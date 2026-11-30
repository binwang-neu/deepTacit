import type { ConnectorId, RecordBody, RecordKind } from './contracts.ts'

const time = (day: number) => '2026-11-' + day + 'T08:00:00Z'
function record(kind: RecordKind, id: string, version: string, title: string, day: number, data: Record<string, string>,
  relations: RecordBody['relations'] = [], extras: Partial<RecordBody> = {}): RecordBody {
  return { kind, id, project: 'BOARD', version, title, businessAt: time(day), revision: 1, updatedAt: time(day),
    fields: Object.entries(data).map(([name, text]) => ({ name, text })), relations, attachmentStatus: 'none', ...extras }
}
const purchase = { kind: 'purchase_order', id: 'PO-V2-17', type: 'purchase' } as const
const receipt = { kind: 'receipt', id: 'GR-V2-17', type: 'receipt' } as const
const inspection = { kind: 'inspection', id: 'QC-V2-17', type: 'inspection' } as const
const approval = record('approval', 'APP-V2-02', 'V2', 'V2 板卡试产审批', 19, {
  审批结果: '条件通过，须满足本表全部生效条件后方可启动试产。',
  生效条件: '采购单 PO-V2-17 对应的 V2 板卡须已到货，并有对应批次的质量放行记录。',
  审批意见: 'V1 试产记录不能用于 V2。本事项没有其他待签的会签步骤。',
}, [purchase])
const erp = [
  record('purchase_order', purchase.id, 'V2', 'V2 板卡采购单', 17, { 供应商承诺到货日: '2026-11-20', 数量: '100 件' }, [receipt]),
  record('receipt', receipt.id, 'V2', 'V2 板卡到货记录', 23, { 实际到货日: '2026-11-23', 到货数量: '100 件', 供应商登记原因: '发运晚了三天。未登记发运推迟的上游原因。' }, [inspection]),
  record('inspection', 'QC-V1-17', 'V1', 'V1 板卡质检放行', 18, { 批次: 'V1-L17', 结果: '放行' }),
  record('inspection', 'QC-PRIVATE', 'V2', '受限质检附件示例', 24, { 范围: '本条只有附件索引，试点账号无权读取附件。' }, [], { attachmentStatus: 'permission_required' }),
  record('purchase_order', 'PO-OTHER', 'V2', '其他项目采购单', 19, { 数量: '1 件' }, [], { project: 'OTHER' }),
]
const quality = record('inspection', inspection.id, 'V2', 'V2 板卡质检放行', 25,
  { 批次: 'V2-L17', 关联到货: 'GR-V2-17', 结果: '100 件抽检通过，准予放行。' })
const corrected = { ...quality, revision: 2, updatedAt: time(26),
  fields: [...quality.fields, { name: '复核备注', text: '补记检验工位，放行结果无变化。' }] }
const pagedOrders = Array.from({ length: 27 }, (_, index) => record('purchase_order', 'PO-PAGE-' + (index + 1), 'V2',
  '分页采购测试记录 ' + (index + 1), 19, { 数量: '1 件' }, [], { project: 'PAGING' }))
export function fixtureRecords(connector: ConnectorId, advanced: boolean) {
  return connector === 'enterprise-oa' ? [approval] : advanced ? [...erp, ...pagedOrders, corrected] : [...erp, ...pagedOrders]
}
export function fixtureChanges(connector: ConnectorId, advanced: boolean) {
  return connector === 'enterprise-oa' ? [approval, approval] : advanced ? [...erp, corrected, quality, corrected] : erp
}
