/** Script-free SVG and evidence panels; the existing Harness panel progressively enhances navigation. */
import { knowledgeLifecycle } from '../domain/knowledge-lifecycle.ts'
import { relationCanvasView } from './relation-canvas-view.ts'
import { escape as e } from '../page.ts'
import { workCanvas, type CanvasRecord, type GraphView, type CanvasEdge } from './canvas.ts'
import type { DomainRepository } from '../domain/repository.ts'
import type { Material } from '../execution/types.ts'
import { knowledgeGraphLaneLabel, knowledgeKindLabel } from '../knowledge-labels.ts'
import { workGraph } from './repository.ts'

const kinds = { trace: '业务轨迹', event: '工作事件', decision: '决策依据', relation: '关系记录', material: '材料' }
const recordLabel = (record: CanvasRecord) => record.kind === 'knowledge' ? knowledgeKindLabel((record.revision.value as { kind?: unknown })?.kind) : kinds[record.kind]
const basis = { material_explicit: '材料明示', inference: '推断', unknown: '待核定', source: '保存的来源', vision_model: '视觉识读候选' }
const freshness = { no_known_change: '暂无已记录变更', needs_revalidation: '依据已变化，需复核', historical_snapshot: '历史时点快照', historical_revision: '引用的历史修订' }
const pair = (label: string, value: unknown) => value === undefined || value === null || value === '' ? '' : '<dt>' + e(label) + '</dt><dd>' + e(Array.isArray(value) ? value.join('；') : value) + '</dd>'
const localSource = (caseId: string, revision: string, image = false) => '/tacit/api/material?' + e(new URLSearchParams({ case: caseId, revision, ...image ? { display: 'image' } : {} }))
const imageKinds = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])

function inspector(record: CanvasRecord, caseId: string, edge?: CanvasEdge): string {
  const r = record.revision, value = r.value as Record<string, any>
  const rule = value.rule as { conditions: string[]; requiredInputs: string[]; exceptions: string[]; guidance: string; validFrom: string | null; validUntil: string | null } | undefined
  const identity = value.identity as Record<string, string | null> | undefined
  const identityLabels: Record<string, string> = { project: '项目', model: '型号', stage: '阶段', batch: '生产批', inspectionBatch: '检验批', acceptanceRound: '验收轮次', sopVersion: 'SOP 版本' }
  const field = (label: string, text: string | undefined) => text ? '<h4>' + label + '</h4><p>' + e(text) + '</p>' : ''
  return '<p class="eyebrow">' + (edge ? '连线依据 · ' + e(edge.type === 'business' ? '业务关系' : '已记录引用') : e(recordLabel(record))) + '</p><h3>' + e(edge?.label ?? record.title) + '</h3>' +
    (edge ? '<p>' + e(edge.type === 'business' ? '关系来自确切业务关系修订，是否成立仍须按下方证据与核验状态判断。' : '连线来自已保存的归属、引用或依赖字段，不额外推断业务因果，也不表示独立核验通过。') + '</p>' : '') +
    '<div class="wg-badges"><span>' + e(basis[record.basis]) + '</span><span>' + (record.kind === 'material' ? '来源非业务结论' : record.machineVerified ? 'AI 独立核验有记录' : 'AI 待独立核验') + '</span><span>' + (record.expertConfirmation ? '人工确认有记录' : '人工未确认') + '</span></div>' +
    '<p class="wg-freshness">' + e(freshness[record.freshness]) + '</p>' +
    (edge ? '<dl>' + pair('起点', edge.fromTitle) + pair('终点', edge.toTitle) + pair('起点修订', edge.from) + pair('终点修订', edge.to) + pair('连线所属记录', record.title) + '</dl>' : '') +
    field('内容', value.description ?? value.statement) + field('推断、限制与未知', record.uncertainty) +
    (identity ? '<h4>业务身份</h4><dl>' + Object.entries(identity).map(([key, value]) => pair(identityLabels[key] ?? key, value ?? '未知')).join('') + '</dl>' + (value.identityGaps ?? []).map((gap: string) => '<p class="notice">' + e(gap) + '</p>').join('') : '') +
    (value.scope ? '<h4>适用范围</h4><dl>' + Object.entries(value.scope).map(([key, value]) => pair(({ process: '流程', product: '产品 / 型号', node: '节点', ...identityLabels } as Record<string, string>)[key] ?? key, value)).join('') + '</dl>' : '') +
    (value.eventType ? '<dl>' + pair('事件类别', value.eventType) + pair('业务发生时间', value.businessTime ?? '未知，未以记录时间代填') + pair('参与者', value.participants?.length ? value.participants : '未知或未记录') + pair('输入', value.inputs) + pair('输出', value.outputs) + pair('结果性质', value.outcome) + '</dl>' : '') +
    (record.kind === 'decision' ? '<dl>' + pair('当时问题', value.question) + pair('已知条件', value.knownConditions) + pair('实际选择', value.choice) + pair('明示理由', value.statedReason ?? '材料未明示') + pair('结果', value.outcome ?? '未知') + pair('未决信息', value.unresolved) + '</dl>' : '') +
    (rule ? '<h4>规则输入与边界</h4><dl>' + pair('适用条件', rule.conditions) + pair('必要输入', rule.requiredInputs) + pair('例外', rule.exceptions.length ? rule.exceptions : '未记录') + pair('操作建议', rule.guidance) + pair('有效起止', (rule.validFrom ?? '未知') + ' → ' + (rule.validUntil ?? '未知')) + '</dl>' : '') +
    '<h4>版本与生成身份</h4><dl>' + pair('修订', 'r' + r.revision) + pair('修订 ID', r.id) + pair('记录时间', r.at) + pair('生成身份', r.actor) + pair('来源类型', r.origin) + '</dl>' +
    (record.kind === 'material' ? '<dl>' + pair('内容摘要', value.hash) + pair('材料类型', value.kind) + pair('解析覆盖', value.coverage) + '</dl>' +
      (imageKinds.has(String(value.kind).toLowerCase()) ? '<figure><img loading="lazy" class="wg-original" alt="' + e(record.title) + '的固定原图" src="' + localSource(caseId, r.id, true) + '"><figcaption>固定原图；浏览不新增 AI 读取凭据。</figcaption></figure>' : '') +
      '<a class="button secondary" target="_blank" rel="noopener" href="' + localSource(caseId, r.id) + '">打开该修订固定原件</a>' +
      ((value as Material).regions ?? []).slice(0, 3).map(region => '<details><summary>保存片段 · ' + e(region.locator) + '</summary><p>' + e(region.text.slice(0, 2000)) + '</p>' + (region.text.length > 2000 ? '<p class="muted">显示前2000字符，请打开固定原件查看全文。</p>' : '') + '</details>').join('') : '') +
    '<h4>原文证据 <span class="count">' + record.evidence.length + '</span></h4>' +
    (record.evidence.map(citation => '<blockquote><p class="meta">' + (citation.role === 'counter' ? '反证 / 需要对照的材料' : '支持材料引用') + '</p><p>' + e(citation.quote) + '</p><p class="meta">' + e(citation.locator ?? citation.regionId) + ' · ' + e(citation.sourceId) + '</p>' +
      (citation.materialRevisionId ? '<a class="button secondary" target="_blank" rel="noopener" href="' + localSource(caseId, citation.materialRevisionId) + '">打开引用时的固定原件</a><p class="meta">材料修订：' + e(citation.materialRevisionId) + '<br>内容摘要：' + e(citation.sourceHash) + '</p>' : '<p class="notice">确切材料版本缺失，不能用当前版本代替。</p>') +
      (citation.context ? '<details><summary>附近原文（固定版本片段）</summary><p>' + e(citation.context) + '</p></details>' : '') + '</blockquote>').join('') || '<p class="muted">没有附加原文引用；请核对来源或未知说明，不能据此视为事实已确认。</p>') +
    '<details><summary>完整记录字段</summary><pre>' + e(JSON.stringify(r.value, null, 2)) + '</pre></details>'
}

export function workRecordView(repository: DomainRepository, caseId: string, revisionId: string): string {
  const revision = repository.revision(revisionId)
  if (revision?.caseId === caseId) {
    const graph = workGraph(repository, caseId, { object: revisionId, limit: 1 })
    const canvas = workCanvas(repository, {
      ...graph,
      items: graph.items.length ? graph.items : [{ ...revision, machineVerified: false, expertConfirmation: false }],
    })
    const record = canvas.nodes.find(node => node.id === revisionId)
    if (record) return '<article id="work-record"><h2>记录与依据</h2>' + inspector(record, caseId, canvas.edges.find(edge => edge.id === revisionId)) + '</article>'
  }
  return '<article id="work-record"><h2>记录与依据</h2><p>此链接未指向本事项中可查看的记录。可在事项总览的成果图谱中查找。</p></article>'
}

function visibleCanvas(repository: DomainRepository, graph: GraphView, currentKnowledgeOnly: boolean) {
  const canvas = workCanvas(repository, graph)
  if (currentKnowledgeOnly) {
    canvas.nodes = canvas.nodes.filter(node => node.kind !== 'knowledge' || knowledgeLifecycle(repository, graph.caseId, node.revision.objectId).state === 'active')
    const visible = new Set(canvas.nodes.map(node => node.id))
    canvas.edges = canvas.edges.filter(edge => visible.has(edge.from) && visible.has(edge.to))
  }
  return canvas
}

/** The overview requests the exact visible record and just its directly linked evidence. */
export function workbenchGraphRecord(repository: DomainRepository, caseId: string, id: string): string {
  const canvas = visibleCanvas(repository, workGraph(repository, caseId, { offset: 0, limit: 100 }), true)
  const edge = canvas.edges.find(item => item.id === id)
  const record = edge?.record ?? canvas.nodes.find(item => item.id === id)
  if (!record) return '<article id="work-record"><h2>记录与依据</h2><p>此记录已不在当前图谱中，请刷新事项后再试。</p></article>'
  const related = new Set<string>()
  for (const item of canvas.edges) {
    if (item.from === id) related.add(item.to)
    if (item.to === id) related.add(item.from)
  }
  return '<article id="work-record" data-graph-detail="' + e(id) + '">' + inspector(record, caseId, edge) + '</article>' +
    '<div data-graph-related-panels hidden>' + canvas.nodes.filter(item => related.has(item.id)).map(item =>
      '<section data-work-panel="' + e(item.id) + '">' + inspector(item, caseId) + '</section>').join('') + '</div>'
}

/** Existing business projection and inspector, rendered by the shared relation canvas. */
export function workCanvasView(repository: DomainRepository, graph: GraphView, params: URLSearchParams, currentKnowledgeOnly = false): string {
  const canvas = visibleCanvas(repository, graph, currentKnowledgeOnly)
  if (!canvas.nodes.length) return '<p class="wb-empty">尚未形成可显示的图谱。可发起调查，让 Agent 核读材料并提交候选。</p>'
  return relationCanvasView({
    nodes: canvas.nodes.map(node => ({ id: node.id, title: node.title, kind: node.kind, label: recordLabel(node) + ' · r' + node.revision.revision,
      lane: node.kind === 'trace' ? 0 : node.kind === 'event' ? 1 : node.kind === 'material' ? 3 : 2,
      search: node.revision.objectId, meta: node.freshness === 'needs_revalidation' ? '依据变化 · 待复核' : basis[node.basis] + (node.kind === 'material' ? '' : node.machineVerified ? ' · 已独立核验' : ' · 待核验'),
      detail: currentKnowledgeOnly ? '' : inspector(node, graph.caseId) })),
    edges: canvas.edges.map(edge => ({ ...edge, detail: currentKnowledgeOnly ? '' : inspector(edge.record, graph.caseId, edge) })), warnings: canvas.warnings,
  }, params, { id: 'work-explorer', compactControls: currentKnowledgeOnly, deferredDetails: currentKnowledgeOnly, label: '成果关系图谱', lanes: ['业务轨迹', '工作事件', knowledgeGraphLaneLabel, '证据材料'],
    spacing: { column: 72, row: 44 },
    help: '实线：业务关系记录，成立与否须核读证据和核验状态；虚线：归属、引用、依赖或原件来源映射。位置与远近不代表时间或因果。点击节点或连线核读依据；画布可滚动浏览。',
    href: extra => {
      const query = new URLSearchParams({ case: graph.caseId, view: 'work' })
      if (currentKnowledgeOnly) query.set('graphRecord', '1')
      for (const key of ['trace', 'asOf', 'page']) if (params.get(key)) query.set(key, params.get(key)!)
      for (const [key, value] of Object.entries(extra)) query.set(key, value)
      return '/tacit/workbench?' + query + '#work-record'
    } })
}
