import { enterpriseSourceReadable } from './enterprise-grants.ts'
/** Browser-only reading of saved material. Never records model receipts or fetches external links. */
import { escape as e } from '../page.ts'
import { safeText } from '../data-policy.ts'
import type { DomainRepository } from './repository.ts'
import type { Material } from '../execution/types.ts'
import type { DomainRevision } from './contracts.ts'
import { feishuConnectionEntry } from './delegation-view.ts'
import { observations } from './observations.ts'
import { currentDelegation } from './delegation.ts'
import { sourceCategories, type SourceCategory } from '../platform-navigation.ts'
import { uiIcon } from './conversation-icons.ts'
import { KV } from '../../kv.ts'
import { viewUrl, workbenchDrawerParent } from './workbench-view.ts'
const categoryInfo = {
  local: ['file', '文件夹、单个文件和内嵌附件'],
  links: ['link', '网页、视频和材料中引用的网址'],
  feishu: ['chat', '会话消息、转发内容和附件'],
  enterprise: ['inbox', '按已授权 OA、ERP 连接查看单据'],
  other: ['inbox', '粘贴的文字、人工补充及其他记录'],
} as const

function locatorCategory(path: string): SourceCategory {
  if (/^feishu(?:-chat)?:/i.test(path)) return 'feishu'
  if (/^(?:link:)?https?:\/\//i.test(path)) return 'links'
  if (/^(?:file:|\/|\.{1,2}\/|~\/|[a-z]:[\\/])/i.test(path) || /^[^:]+[\\/]/.test(path)) return 'local'
  return 'other'
}

function materialCategories(materials: Material[]) {
  const byId = new Map(materials.map(material => [material.id, material]))
  const direct = new Map<string, SourceCategory>()
  for (const material of materials) {
    const paths = material.paths ?? []
    if (material.enterprise) direct.set(material.id, 'enterprise')
    else if (material.remote?.provider === 'feishu' || paths.some(path => locatorCategory(path) === 'feishu')) direct.set(material.id, 'feishu')
    else if (material.kind === 'remote' || paths.some(path => locatorCategory(path) === 'links' || /[/\\]media-imports[/\\][a-f0-9]{64}[/\\]/.test(path))
      || material.regions?.some(region => region.locator === 'url-reference')) direct.set(material.id, 'links')
    else if (paths.some(path => locatorCategory(path) === 'local' || !/^[a-z][\w+.-]*:/i.test(path))) direct.set(material.id, 'local')
  }
  // Embedded attachments and derived images can carry only their parent's source ID.
  function inherited(material: Material): SourceCategory {
    const pending = [material], visited = new Set<string>()
    for (let i = 0; i < pending.length; i++) {
      const next = pending[i]!
      if (visited.has(next.id)) continue
      visited.add(next.id)
      const category = direct.get(next.id)
      if (category) return category
      for (const parent of next.parents ?? []) {
        const candidate = byId.get(parent.sourceId)
        if (candidate) pending.push(candidate)
      }
    }
    return 'other'
  }
  return new Map(materials.map(material => [material.id, inherited(material)]))
}

// An identical file can have independent imports in several chats and on disk.
// Bind each group entry to its own most recent saved revision.
function feishuChatMaterials(rows: DomainRevision[], inputs: string[], subscribed: string[]) {
  const groups = new Map<string, Map<string, DomainRevision>>()
  function group(chat: string) {
    let entries = groups.get(chat)
    if (!entries) {
      entries = new Map()
      groups.set(chat, entries)
    }
    return entries
  }
  for (const input of inputs) {
    const chat = /^feishu(?:-chat)?:(oc_[\w-]+):om_[\w-]+$/.exec(input)?.[1]
    if (chat) group(chat)
  }
  for (const chat of subscribed) group(chat)
  const children = new Map<string, DomainRevision[]>()
  const pending: { chat: string; row: DomainRevision }[] = []
  for (const row of rows) {
    const material = row.value as Material
    const paths = material.paths ?? []
    const chats = new Set<string>()
    if (material.remote?.provider === 'feishu' && /^oc_[\w-]+$/.test(material.remote.chatId)) chats.add(material.remote.chatId)
    for (const path of paths) {
      const chat = /^feishu(?:-chat)?:(?:\/\/)?(oc_[\w-]+)(?:[/:]|$)/.exec(path)?.[1]
      if (chat) chats.add(chat)
    }
    if (!chats.size && (material.remote?.provider === 'feishu' || paths.some(path => locatorCategory(path) === 'feishu'))) chats.add('unassigned')
    if (chats.size) {
      for (const chat of chats) pending.push({ chat, row })
    }
    if (material.kind !== 'remote' && !material.regions?.some(region => region.locator === 'url-reference')) {
      for (const parent of material.parents ?? []) {
        if ((paths.length || chats.size) && !parent.locator?.startsWith('zip:')) continue
        const siblings = children.get(parent.sourceId) ?? []
        siblings.push(row)
        children.set(parent.sourceId, siblings)
      }
    }
  }
  for (let i = 0; i < pending.length; i++) {
    const { chat, row } = pending[i]!, entries = group(chat)
    const current = entries.get(row.objectId)
    if (!current || row.revision > current.revision) entries.set(row.objectId, row)
    if (!current) for (const child of children.get(row.objectId) ?? []) pending.push({ chat, row: child })
  }
  return groups
}

export function savedMaterials(repository: DomainRepository, caseId: string, params: URLSearchParams,
  controls: { enterprise?: (connector: string | null) => string; local?: () => string; feishu?: (chat: string) => string; settings?: () => string; reception?: (chat: string, name: string) => string; reparse?: (revision: DomainRevision) => string } = {}): string {
  const rows = repository.revisions(caseId, 'material')
    .filter(row => (row.value as Material).kind !== 'enterprise_scope' && enterpriseSourceReadable(repository, caseId, row.objectId))
  const latest = new Map(rows.map(revision => [revision.objectId, revision]))
  const materials = [...latest.values()]
  const categories = materialCategories(materials.map(row => row.value as Material))
  const query = (params.get('q') ?? '').trim().slice(0, 500)
  const selected = params.get('source')
  const exact = selected?.startsWith('rev-') ? repository.revision(selected) : undefined
  let chosen = exact?.caseId === caseId && exact.kind === 'material' && (exact.value as Material).kind !== 'enterprise_scope' && enterpriseSourceReadable(repository, caseId, exact.objectId) ? exact : latest.get(selected ?? '')
  const requestedCategory = params.get('sourceCategory') as SourceCategory | null
  const category = requestedCategory ?? (chosen && categories.get((chosen.value as Material).id))
  const categoryUrl = (key: SourceCategory) => viewUrl(caseId, 'materials', { sourceCategory: key })
  const back = workbenchDrawerParent(viewUrl(caseId, 'materials'), '全部信息源')
  const inputs = currentDelegation(repository, caseId)?.value.sourceInputs ?? []
  const needsChatIndex = !category || category === 'feishu'
  const chats = needsChatIndex ? feishuChatMaterials(rows, inputs, observations(repository, caseId).map(item => item.value.chatId)) : new Map<string, Map<string, DomainRevision>>()
  const chatMaterials = new Set([...chats.values()].flatMap(entries => [...entries.keys()]))
  const currentInCategory = (row: DomainRevision, key: SourceCategory) => {
    const material = row.value as Material
    return categories.get(material.id) === key && !((key === 'links' || key === 'enterprise') && material.supersededBy?.length)
  }
  if (!category && !params.has('q') && !params.has('page')) {
    const cards = (Object.keys(sourceCategories) as SourceCategory[]).filter(key => key !== 'enterprise' || controls.enterprise || materials.some(row => currentInCategory(row, key))).map(key => {
      const count = key === 'feishu' ? chatMaterials.size : materials.filter(row => currentInCategory(row, key)).length
      const [icon, description] = categoryInfo[key]
      return '<a href="' + e(categoryUrl(key)) + '" class="wb-source-category">' + uiIcon(icon) +
        '<span><strong>' + sourceCategories[key] + '</strong><small>' + description + '</small></span><span class="wb-source-count">' + count + ' 份材料</span>' + uiIcon('chevron') + '</a>'
    })
    const shared = materials.filter(row => chatMaterials.has(row.objectId) && categories.get((row.value as Material).id) !== 'feishu').length
    const countNote = shared ? '<p class="meta">' + shared + ' 份材料也从其他来源收录，分别计入对应类别。</p>' : ''
    return (params.has('source') ? '<p role="alert">当前事项中没有这个材料。</p>' : '') +
      '<section class="wb-source-index" aria-label="信息源类别"><h2>信息源类别</h2><nav>' + cards.join('') + '</nav>' + countNote + '</section>' + (controls.settings?.() ?? '')
  }
  let group = materials.filter(row => !category || currentInCategory(row, category))
  const chatNames = category === 'feishu' ? repository.store.get(KV.sources.labels('feishu')) ?? {} : {}
  const chatName = (id: string) => id === 'unassigned' ? '来源会话待确认' : chatNames[id] || id
  let chat = params.get('sourceChat')
  let backLink = back, title = category ? sourceCategories[category] : '材料搜索'
  if (category === 'feishu') {
    if (!chat && chosen) {
      const source = chosen
      const remoteChat = (source.value as Material).remote?.chatId
      chat = (remoteChat && chats.get(remoteChat)?.has(source.objectId) ? remoteChat : undefined) ??
        [...chats].find(([, entries]) => entries.get(source.objectId)?.id === source.id)?.[0] ??
        [...chats].find(([, entries]) => entries.has(source.objectId))?.[0] ?? null
    }
    if (!chat) {
      const labelCounts = new Map<string, number>()
      for (const id of chats.keys()) labelCounts.set(chatName(id), (labelCounts.get(chatName(id)) ?? 0) + 1)
      const cards = [...chats].map(([id, entries]) => '<div class="wb-chat-card"><a class="wb-source-category" href="' +
        e(viewUrl(caseId, 'materials', { sourceCategory: 'feishu', sourceChat: id })) + '">' + uiIcon('chat') +
        '<span><strong>' + e(chatName(id)) + '</strong>' + (labelCounts.get(chatName(id))! > 1 ? '<small>' + e(id) + '</small>' : '') + '</span><span class="wb-source-count">' + entries.size + ' 份材料</span>' + uiIcon('chevron') + '</a>' + (controls.reception?.(id, chatName(id)) ?? '') + '</div>')
      return '<section class="wb-source-index">' + back + '<h2>飞书会话</h2>' + (cards.length && controls.reception ? '<p class="meta">群消息仅作资料收集，@ 机器人也不会触发回复或工单。接收方式对使用该机器人的所有事项生效。</p>' : '') + '<nav aria-label="按飞书会话查看材料">' + cards.join('') +
        '</nav>' + (cards.length ? '' : '<p>本事项还没有飞书会话。</p>') + '<p>' + feishuConnectionEntry(caseId) + '</p></section>'
    }
    backLink = workbenchDrawerParent(categoryUrl('feishu'), '飞书会话')
    const entries = chats.get(chat)
    if (!entries) return backLink + '<p role="alert">本事项没有这个飞书会话。</p>'
    group = [...entries.values()]
    chosen = chosen && entries.has(chosen.objectId) && (chosen.value as Material).remote?.chatId === chat ? chosen
      : entries.get(chosen?.objectId ?? selected ?? '')
    title = chatName(chat)
  } else if (chosen && category && categories.get((chosen.value as Material).id) !== category) {
    chosen = undefined
  }
  const connection = category === 'enterprise' ? params.get('sourceConnection') ?? (chosen?.value as Material | undefined)?.enterprise?.connector ?? null : null
  if (category === 'enterprise') {
    const view = controls.enterprise?.(connection) ?? '<h2>企业系统</h2><p>本事项尚无企业来源。</p>'
    if (!connection) return back + view
    group = group.filter(row => (row.value as Material).enterprise?.connector === connection)
    if (chosen && (chosen.value as Material).enterprise?.connector !== connection) chosen = undefined
    backLink = '<a class="wb-source-back" href="' + e(categoryUrl('enterprise')) + '">← 企业系统</a>' + view
    title = '连接材料'
  }
  const matches = group.filter(row => (row.value as Material).title.toLowerCase().includes(query.toLowerCase()))
  const page = Math.min(Math.max(0, Math.floor(Number(params.get('page')) || 0)), Math.max(0, Math.ceil(matches.length / 20) - 1))
  const filters: Record<string, string> = category ? { sourceCategory: category } : {}
  if (chat) filters.sourceChat = chat
  if (connection) filters.sourceConnection = connection
  if (query) filters.q = query
  const links = (p: number) => viewUrl(caseId, 'materials', { ...filters, page: String(p) })
  if (chosen && category) backLink = workbenchDrawerParent(page || query ? links(page) : viewUrl(caseId, 'materials', filters),
    chat ? '群材料' : sourceCategories[category])
  const names = category === 'feishu' ? [] : [...new Set(inputs.filter(input => locatorCategory(input) === category).map(input => safeText(input)))]
  let context = names.length ? '<details class="wb-source-origins"><summary>委托中指定的来源 · ' + names.length + '</summary><ul>' +
    names.map(name => '<li>' + e(name) + '</li>').join('') + '</ul></details>' : ''
  if (category === 'links') {
    const references = new Map<string, Material>()
    for (const row of materials) {
      const material = row.value as Material
      for (const link of material.links ?? []) if (!references.has(link.url)) references.set(link.url, material)
    }
    const historical = materials.filter(row => categories.get((row.value as Material).id) === 'links' && (row.value as Material).supersededBy?.length)
    if (historical.length) context += '<details class="wb-source-origins"><summary>历史访问记录 · ' + historical.length + '</summary><ul>' +
      historical.map(row => '<li><a href="' + e(viewUrl(caseId, 'materials', { source: row.objectId })) + '#material-preview">' + e((row.value as Material).title) + '</a></li>').join('') + '</ul></details>'
    if (references.size) context += '<details class="wb-source-origins"><summary>材料中发现的链接 · ' + references.size + '</summary><ul>' +
      [...references].map(([url, from]) => '<li>' + e(safeText(url)) + ' · <a href="' + e(viewUrl(caseId, 'materials', { source: from.id })) + '#material-preview">' + e(from.title) + '</a></li>').join('') + '</ul></details>'
  }
  const accessByMaterial = new Map<string, string>()
  if (group.some(row => (row.value as Material).kind === 'remote')) {
    for (const row of repository.store.db.prepare('SELECT value FROM tacit_link_attempt WHERE case_id=? ORDER BY rowid').all(caseId)) {
      const attempt = JSON.parse(String(row.value)) as import('./link-access.ts').LinkAccess
      if (!attempt.materialId) continue
      if (attempt.diagnostics?.some(item => item.category === 'document_verification_required')) accessByMaterial.set(attempt.materialId, '网站要求人工验证')
      else if (attempt.diagnostics?.some(item => item.category === 'source_not_allowed')) accessByMaterial.set(attempt.materialId, '该次访问受来源规则限制')
      else if (attempt.coverage === 'permission_required') accessByMaterial.set(attempt.materialId, '需要文档阅读权限或网站验证')
    }
  }
  function noBody(material: Material) {
    if (material.kind !== 'remote' || material.regions.length) return ''
    return '网页正文未取得 · ' + (accessByMaterial.get(material.id) ?? (material.coverage === 'permission_required' ? '需要文档阅读权限' : '仅保存了访问记录'))
  }
  const heading = '<header class="wb-source-heading">' + backLink + '<h2>' + e(title) + '</h2></header>'
  let preview = ''
  if (params.has('source') && !chosen) preview = '<p role="alert" class="notice">当前范围内没有这个材料。请从下方列表选择。</p>'
  if (chosen) {
    const material = chosen.value as Material, index = Math.max(0, material.regions.findIndex(region => region.id === params.get('region')))
    const regions = material.regions.slice(Math.max(0, index - 1), Math.max(0, index - 1) + 8)
    const image = ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(material.kind.toLowerCase())
      ? '<figure><img class="wb-original-image" alt="' + e(material.title) + '的固定原图" src="/tacit/api/material?' + e(new URLSearchParams({ case: caseId, revision: chosen.id, display: 'image' })) + '"><figcaption class="muted">固定原图，仅供人工核对。打开图片不会调用模型或新增AI读取凭据，文字识读也不证明连线和全部细节已核验。</figcaption></figure>' : ''
    const enterprise = material.enterprise?.record
    const provenance = enterprise ? '<p class="meta">' + e([enterprise.id, enterprise.project, enterprise.version,
      '修订 ' + enterprise.revision, '来源更新时间 ' + enterprise.updatedAt, '采集时间 ' + material.importedAt].join(' · ')) + '</p>' : ''
    const parents = (material.parents ?? []).flatMap(parent => {
      const archive = parent.locator?.startsWith('zip:')
      const original = archive ? (group.find(row => row.objectId === parent.sourceId) ?? latest.get(parent.sourceId))
        : category === 'feishu' ? rows.find(row => row.objectId === parent.sourceId && (row.value as Material).remote?.chatId === chat) : undefined
      if (!original) return []
      return ['<a class="button secondary" href="' + e(viewUrl(caseId, 'materials', { ...(group.includes(original) || !archive ? filters : {}), source: original.id,
        ...(!archive && parent.locator ? { region: parent.locator.split('/')[0]!.replace(/^message:/, '') } : {}) })) +
        '#material-preview">' + (archive ? '查看所在 ZIP 原件' : '查看附件所在飞书消息') + '</a>' +
        (archive ? ' <small>' + e(safeText(parent.locator.slice(4))) + '</small>' : '')]
    })
    const entries = material.kind === 'zip' && material.attachments?.length ? '<section><h3>包内文件</h3><ul>' +
      material.attachments.map(entry => {
        const child = entry.materialId && (group.find(row => row.objectId === entry.materialId) ?? latest.get(entry.materialId))
        return '<li>' + (child ? '<a href="' + e(viewUrl(caseId, 'materials', { ...(group.includes(child) ? filters : {}), source: child.id })) +
          '#material-preview">' + e(safeText(entry.name)) + ' →</a> · ' + e((child.value as Material).regions.length + ' 个文字片段')
          : e(safeText(entry.name)) + ' · 见解析记录') + '</li>'
      }).join('') + '</ul></section>' : ''
    const regionPreview = (region: Material['regions'][number]) => {
      const label = enterprise && (region.locator === 'record' ? '单据标识' : region.locator.startsWith('relation:') ? '关联单据' : region.text.split('：', 1)[0])
      const text = label && region.locator.startsWith('field:') ? region.text.slice(label.length + 1) : region.text
      return '<section class="wb-source-region"><h3>' + (label ? e(label) : e(region.locator ?? region.id) + ' <small>' + e(region.id) + '</small>') + '</h3><p>'
        + e(safeText(text.slice(0, 8000))) + '</p>' + (text.length > 8000 ? '<p class="muted">此片段仅显示前8000字符；请下载固定原件查看完整内容。</p>' : '') + '</section>'
    }
    preview = '<article id="material-preview"><h2>' + e(material.title) + '</h2><p class="muted">以下是已保存的文字或候选识读片段。你浏览本页不会调用 AI，也不会计作 AI 已核读。</p>' + image + provenance +
      (parents.length ? '<p>' + parents.join(' · ') + '</p>' : '') + entries + (controls.reparse?.(chosen) ?? '') +
      (material.warnings?.length ? '<details><summary>解析限制与警告 · ' + material.warnings.length + '</summary>' + material.warnings.map(warning => '<p class="notice">' + e(safeText(warning)) + '</p>').join('') + '</details>' : '') +
      (regions.map(regionPreview).join('') || (entries ? '' : '<p>没有可显示的文字。图片、图形或无法解析内容请下载原件核对，不能据此当作已理解。</p>')) +
      '<p class="muted">显示选定位置附近最多8个片段，不代表全文已覆盖。</p><a class="button secondary" href="/tacit/api/material?' + e(new URLSearchParams({ case: caseId, revision: chosen.id })) + '">下载固定原件</a></article>'
    if (noBody(material)) preview = '<article id="material-preview"><h2>' + e(material.title) + '</h2><p>' + e(noBody(material)) + '</p>' +
      '<a class="button secondary" href="/tacit/api/material?' + e(new URLSearchParams({ case: caseId, revision: chosen.id })) + '">下载本次访问记录</a></article>'
  }
  return heading + preview + context + (category === 'local' ? controls.local?.() ?? '' : category === 'feishu' ? (chat === 'unassigned' ? '' : controls.feishu?.(chat!) ?? '') : '') + '<article id="saved-materials"><h2>已保存材料 <span class="count">' + group.length + '</span></h2>' +
    '<form method="get" action="/tacit/workbench" class="wb-search" data-source-search>' + (connection ? '<input type="hidden" name="sourceConnection" value="' + e(connection) + '">' : '') + (chat ? '<input type="hidden" name="sourceChat" value="' + e(chat) + '">' : '') + (category ? '<input type="hidden" name="sourceCategory" value="' + e(category) + '">' : '') + '<input type="hidden" name="case" value="' + e(caseId) + '"><input type="hidden" name="view" value="materials"><label>按材料名称查找<input name="q" value="' + e(query) + '" maxlength="500" placeholder="例如：聊天、生产、图片"></label><button class="secondary" type="submit">查找材料</button></form>' +
    (matches.slice(page * 20, (page + 1) * 20).map(revision => {
      const material = revision.value as Material
      return '<div class="wb-material-row"><div><strong>' + e(material.title) + '</strong><p class="meta">' + (noBody(material) || ((material.kind === 'remote' ? '网页正文' : material.enterprise ? '企业单据' : e(material.kind)) + ' · ' + material.regions.length + ' 个文字片段 · ' +
        (material.coverage === 'complete' ? '解析范围完整，不代表已核读' : material.coverage === 'partial' ? '部分可解析，仍有缺口' : '解析范围需核对'))) + ((material as { historical?: boolean }).historical ? ' · 历史材料' : '') + '</p></div><a class="button secondary" href="' + e(viewUrl(caseId, 'materials', { ...filters, page: String(page), source: revision.objectId })) + '#material-preview">' + (noBody(material) ? '查看访问记录' : '查看文字与原件') + ' →</a></div>'
    }).join('') || '<p class="wb-empty">' + (query ? '没有名称匹配的材料。请换个关键词，或清空搜索查看全部。' : chat ? '此会话暂无已保存材料。' : '此类别暂无已保存材料。') + '</p>') +
    '<div class="wb-actions">' + (page > 0 ? '<a class="button secondary" href="' + e(links(page - 1)) + '#saved-materials">上一页</a>' : '') + '<span class="muted">第 ' + (page + 1) + ' 页 · 匹配 ' + matches.length + ' 份，每页最多20份</span>' + (matches.length > (page + 1) * 20 ? '<a class="button secondary" href="' + e(links(page + 1)) + '#saved-materials">下一页</a>' : '') + '</div></article>'
}
