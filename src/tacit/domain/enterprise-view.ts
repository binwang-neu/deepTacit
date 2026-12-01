import { randomUUID } from 'node:crypto'
import type { Runtime } from '../../app/runtime.ts'
import { activeConnector } from '../../enterprise/client.ts'
import { ConnectorId, connectorIds, connectorKinds, connectorLabels, recordLabels, type ConnectorId as Connection } from '../../enterprise/contracts.ts'
import { escape as e } from '../page.ts'
import { safeText } from '../data-policy.ts'
import type { Material } from '../execution/types.ts'
import { uiIcon } from './conversation-icons.ts'
import { enterpriseMeta } from './enterprise-evidence.ts'
import { enterpriseGrants } from './enterprise-grants.ts'
import { enterpriseObservation } from './enterprise-observation.ts'
import type { DomainRepository } from './repository.ts'
import { viewUrl } from './workbench-view.ts'

export const ENTERPRISE_SOURCE_ACTION = '/tacit/enterprise/source'
const hidden = (name: string, value: string | number) => '<input type="hidden" name="' + name + '" value="' + e(value) + '">'
export const enterpriseProbeKey = (id: Connection) => 'probe:' + id
export function enterpriseSources(runtime: Runtime, repository: DomainRepository, caseId: string, connector: string | null, token?: string) {
  const grants = enterpriseGrants(repository, caseId)
  const link = (id?: Connection) => viewUrl(caseId, 'materials', { sourceCategory: 'enterprise', ...(id ? { sourceConnection: id } : {}) })
  const selected = ConnectorId.safeParse(connector)
  if (!selected.success) return '<section class="wb-source-index"><h2>企业系统</h2><nav>' + connectorIds.map(id => {
    const status = activeConnector(runtime, id) ? '已启用' : runtime.sources.kind(id) ? '未启用' : '未安装'
    return '<a class="wb-source-category" href="' + e(link(id)) + '">' + uiIcon(id === 'enterprise-oa' ? 'file' : 'inbox')
      + '<span><strong>' + connectorLabels[id] + '</strong></span><small class="wb-source-status">' + status + '</small>' + uiIcon('chevron') + '</a>'
  }).join('') + '</nav></section>'
  const id = selected.data, connection = activeConnector(runtime, id), online = !!connection
  const probeResult = enterpriseMeta<{ state: string; at: string; generation?: number }>(repository, enterpriseProbeKey(id))
  const probe = connection && probeResult?.generation === connection.generation ? probeResult : undefined
  const form = (action: string, fields: string, button: string) => !token ? '' :
    '<form method="post" action="' + ENTERPRISE_SOURCE_ACTION + '">' + hidden('token', token) + hidden('key', randomUUID())
    + hidden('caseId', caseId) + hidden('action', action) + hidden('connector', id) + fields
    + '<button type="submit" class="button secondary">' + button + '</button></form>'
  const scopes = grants.filter(grant => grant.value.connector === id).map(({ value, revision }) => {
    const { scope, observe, active, rootId } = value
    const status = !active ? '已撤销' : !online ? '来源离线' : !observe ? '持续观察已关闭' : '持续观察已开启'
    const observed = enterpriseObservation(repository, caseId, rootId)
    const observation = observed.lastSuccess ? '最近一次成功收件 ' + observed.lastSuccess + ' · 待处理 ' + observed.pending + ' 条' : '尚无收件记录'
    const fields = hidden('rootId', rootId) + hidden('expectedRevision', revision.revision)
    return '<li><strong>' + e(scope.project + ' · ' + scope.versions.join('、')) + '</strong><p>' + e(scope.kinds.map(kind => recordLabels[kind]).join('、'))
      + ' · ' + e(scope.from.slice(0, 10) + ' 至 ' + scope.to.slice(0, 10)) + '</p><p class="meta">' + status
      + (active && observe ? ' · ' + (observed.state === 'retry' ? '暂时不可用，等待重试 · ' : '') + e(observation) : '') + '</p>'
      + (active ? '<div class="wb-actions">' + form(observe ? 'quiet' : 'observe', fields, observe ? '关闭持续观察' : '开启持续观察')
        + form('revoke', fields, '撤销授权') + '</div>' : '') + '</li>'
  }).join('')
  const setup = !online ? '<p>' + (runtime.sources.kind(id) ? '在运行管理启用该来源后，可新增授权和读取单据。' : '在 Harness 插件管理安装该来源，再到运行管理启用。') + '</p>' :
    (probe ? '<p role="status">' + (probe.state === 'ok' ? '上次 MCP 连接测试通过' : '上次 MCP 连接测试失败') + ' · ' + e(probe.at) + '</p>' : '')
    + form('test', '', '测试连接')
    + (token ? '<details><summary>本事项添加读取授权</summary>' + form('grant',
      '<label>项目代码<input name="project" value="BOARD" required maxlength="80"></label>'
      + '<label>产品版本（用逗号分隔）<input name="versions" value="V2" required maxlength="200"></label>'
      + '<fieldset><legend>允许读取的单据</legend>' + connectorKinds[id].map(kind =>
        '<label><input type="checkbox" name="kinds" value="' + kind + '" checked> ' + recordLabels[kind] + '</label>').join('') + '</fieldset>'
      + '<label>起始日期（UTC）<input type="date" name="from" value="2026-11-01" required></label>'
      + '<label>结束日期（UTC）<input type="date" name="to" value="2026-11-30" required></label>'
      + '<label><input type="checkbox" name="observe" value="yes"> 持续观察此授权范围</label>', '保存读取授权') + '</details>' : '')
  return '<section aria-label="企业连接"><h2>' + connectorLabels[id] + '</h2>' + setup
    + (scopes ? '<h3>本事项授权</h3><ul>' + scopes + '</ul><p class="muted">在当前事项对话中提出问题，DT 可在授权范围内按需查单。</p>' : '<p>本事项尚未授权此来源。</p>') + '</section>'
}

export function enterpriseInvestigationHistory(repository: DomainRepository, caseId: string) {
  const actions: Record<string, string> = { search: '查找', read: '读取' }
  const states: Record<string, string> = { ok: '已找到索引', saved: '已保存', not_found: '单据缺失', permission_required: '缺少权限',
    rate_limited: '暂时限流', unavailable: '来源不可用' }
  const rows = repository.revisions(caseId, 'artifact').filter(revision => revision.objectId.startsWith('enterprise-audit-')).slice(-40).reverse()
  if (!rows.length) return ''
  const readableRoots = new Set(enterpriseGrants(repository, caseId).filter(grant => grant.value.active).map(grant => grant.value.rootId))
  return '<details><summary>企业系统取证记录</summary><ul>' + rows.map(row => {
    const value = row.value as { rootId: string; connector: Connection; action: string; state: string; kind: keyof typeof recordLabels; id?: string;
      count?: number; parent?: string; materialRevisionId?: string }
    const revision = value.materialRevisionId && repository.revision(value.materialRevisionId)
    const material = revision && revision.value as Material
    const source = material && material.enterprise && readableRoots.has(material.enterprise.rootId)
      ? ' <a href="' + e(viewUrl(caseId, 'materials', { sourceCategory: 'enterprise', sourceConnection: value.connector, source: value.materialRevisionId! }))
        + '#material-preview">查看原件</a>' : ''
    return '<li>' + e([connectorLabels[value.connector], actions[value.action], recordLabels[value.kind],
      value.id, typeof value.count === 'number' ? value.count + ' 条' : undefined, states[value.state], value.parent ? '沿原件关联查找' : undefined]
      .filter((item): item is string => !!item).map(item => safeText(item)).join(' · ')) + source + '</li>'
  }).join('') + '</ul></details>'
}
