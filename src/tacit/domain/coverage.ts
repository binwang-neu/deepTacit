import { enterpriseSourceReadable } from './enterprise-grants.ts'
/** Operational read/gap projection over Harness receipts. No fetching, task state or implicit retry. */
import type { DomainRepository } from './repository.ts'
import { domainDigest } from './repository.ts'
import type { InvestigationMandate, TaskBinding } from './contracts.ts'
import type { CallReservation } from './budget.ts'
import { caseMaterials, materialPages, materialSetSnapshot, withinSourceRoots } from './materials.ts'
import { caseImpact } from './impact.ts'
import { safeText } from '../data-policy.ts'
import { imageCallMatches } from './image-delivery.ts'

interface ReadReceipt extends TaskBinding { sourceId: string; locator: string; contentHash: string; at: string }
interface LinkAccess { sourceId: string; url: string; state: string; coverage?: string; materialId?: string; warnings?: string[]; diagnostics?: import('../execution/links.ts').LinkDiagnostic[]; attemptId?: string; attemptNumber?: number; at?: string }
export interface CoverageScope { sourceIds?: readonly string[]; sessionId?: string }
export interface ReadGap { id: string; sourceId: string; title: string; kind: 'material' | 'link'; state: string; reason: string; nextAction: string }

export function investigationCoverage(repository: DomainRepository, caseId: string, scope: CoverageScope = {}) {
  const all = caseMaterials(repository, caseId).filter(source => enterpriseSourceReadable(repository, caseId, source.id)), byId = new Map(all.map(source => [source.id, source]))
  const parents = (id: string) => byId.get(id)?.parents.map(parent => parent.sourceId) ?? []
  const sources = all.filter(source => source.kind !== 'enterprise_scope' && !source.supersededBy?.length && (!scope.sourceIds || withinSourceRoots(source.id, scope.sourceIds, parents)))
  const rows = (table: 'tacit_model_call' | 'tacit_link_access') => {
    if (!repository.store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) return []
    return repository.store.db.prepare(table === 'tacit_model_call' ? "SELECT value FROM tacit_model_call WHERE json_extract(value,'$.caseId')=? ORDER BY id"
      : 'SELECT value FROM tacit_link_access WHERE case_id=? ORDER BY id').all(caseId).map(row => JSON.parse(String(row.value)))
  }
  const mandates = new Map<string, InvestigationMandate | undefined>()
  const assignmentKey = (value: { ticketId?: string; assignmentId?: string }) => JSON.stringify([value.ticketId, value.assignmentId])
  const assignments = new Map<string, { binding: TaskBinding; allows: (sourceId: string) => boolean }>()
  const snapshots = new Map<string, string>()
  for (const row of repository.store.db.prepare('SELECT value FROM tacit_task_binding WHERE case_id=? ORDER BY rowid').all(caseId)) {
    const binding = JSON.parse(String(row.value)) as TaskBinding
    if (scope.sessionId && binding.sessionId !== scope.sessionId) continue
    if (!mandates.has(binding.mandateId)) mandates.set(binding.mandateId, repository.mandate(binding.mandateId))
    const mandate = mandates.get(binding.mandateId)
    if (mandate?.caseId !== caseId || !repository.store.tickets.get(binding.ticketId)?.assignments.some(assignment => assignment.id === binding.assignmentId)) continue
    const snapshotKey = JSON.stringify(binding.sourceIds)
    if (!snapshots.has(snapshotKey)) snapshots.set(snapshotKey, materialSetSnapshot(all, binding.sourceIds))
    if (binding.inputSnapshot !== snapshots.get(snapshotKey)) continue
    const mandateRoots = new Set(mandate.sourceIds), taskRoots = binding.sourceIds ? new Set(binding.sourceIds) : mandateRoots
    const allowed = new Map<string, boolean>()
    assignments.set(assignmentKey(binding), { binding, allows: sourceId => {
      if (!allowed.has(sourceId)) allowed.set(sourceId, withinSourceRoots(sourceId, mandateRoots, parents)
        && (taskRoots === mandateRoots || withinSourceRoots(sourceId, taskRoots, parents)))
      return allowed.get(sourceId)!
    } })
  }
  const bindings = [...assignments.values()].map(item => item.binding)
  const readsBySource = new Map<string, ReadReceipt[]>()
  for (const row of repository.store.db.prepare('SELECT value FROM tacit_read_receipt WHERE case_id=? ORDER BY id').all(caseId)) {
    const read = JSON.parse(String(row.value)) as ReadReceipt, assignment = assignments.get(assignmentKey(read))
    if (!assignment || assignment.binding.sessionId !== read.sessionId || assignment.binding.inputSnapshot !== read.inputSnapshot || !assignment.allows(read.sourceId)) continue
    const reads = readsBySource.get(read.sourceId)
    if (reads) reads.push(read)
    else readsBySource.set(read.sourceId, [read])
  }
  const calls = (rows('tacit_model_call') as CallReservation[]).filter(call => {
    const assignment = assignments.get(assignmentKey(call))
    return assignment && assignment.binding.sessionId === call.sessionId
  })
  const changed = new Set(caseImpact(repository, caseId).affected.map(item => item.revisionId))
  const gaps: ReadGap[] = []
  const materials = sources.map(source => {
    const revisionId = repository.latest(caseId, source.id)!.id, pages = materialPages(source)
    const exact = readsBySource.get(source.id) ?? [], image = /^(png|jpg|jpeg|webp|tiff|tif|bmp|gif)$/.test(source.kind)
    const wasRead = (page: typeof pages[number], sessionId?: string) => exact.some(read => (!sessionId || read.sessionId === sessionId)
      && read.locator === page.locator && read.contentHash === page.hash)
    const readPages = pages.filter(page => wasRead(page)).length, missing = pages.filter(page => !wasRead(page))
    const sessions = [...new Set(exact.map(read => read.sessionId))]
    const completeTextSessions = pages.length ? sessions.filter(id => pages.every(page => wasRead(page, id))) : []
    const originalReads = exact.filter(read => read.locator === 'image' && read.contentHash === source.hash)
    const deliveries = calls.filter(call => call.state === 'settled' && !call.completionStatus && /^[a-f0-9]{64}$/.test(call.result?.digest ?? '')
      && Number.isFinite(Date.parse(call.settledAt ?? ''))
      && imageCallMatches(call, source, exact, bindings.find(binding => binding.sessionId === call.sessionId && binding.assignmentId === call.assignmentId)!.inputSnapshot))
    const network = deliveries.filter(call => call.request?.transport === 'network')
    const stale = changed.has(revisionId)
    const state = stale ? 'stale_context' : image ? network.length ? 'image_sent' : deliveries.length ? 'image_fixture' : originalReads.length ? 'image_opened' : 'image_unread'
      : ['permission_required', 'unreadable', 'unsupported'].includes(source.coverage) ? source.coverage
      : !pages.length ? 'no_text' : readPages < pages.length ? readPages ? 'partly_read' : 'unread'
      : source.coverage === 'partial' ? 'partial_parse' : 'text_read'
    const complete = state === 'text_read' || state === 'image_sent'
    if (!complete) gaps.push({ id: 'material:' + source.id, sourceId: source.id, title: safeText(source.title), kind: 'material', state,
      reason: ({ stale_context: '该材料的业务上下文已有变更', image_fixture: '只有测试传输记录，没有真实模型接收图片的记录', image_opened: '原图已打开为附件，尚无成功模型调用的送入记录',
        image_unread: '尚未核读原图，OCR文字不能代替原图', permission_required: '材料需要授权', unreadable: '未取得可读内容', unsupported: '当前解析方式不支持该材料',
        no_text: '没有可供核读的正文区域', partly_read: '已核读部分文本单元', unread: '尚未读取正文', partial_parse: '已读完已提取文本，原件覆盖有限' } as Record<string, string>)[state]!,
      nextAction: stale ? 'revalidate_context' : image ? ['png', 'jpg', 'jpeg', 'webp'].includes(source.kind) ? originalReads.length ? 'continue_model_with_image' : 'read_original_image' : 'supply_supported_image'
        : missing.length ? 'read_next_page' : 'supply_or_reparse_material' })
    return { id: 'material:' + source.id, sourceId: source.id, revisionId, title: safeText(source.title), kind: source.kind, parsingCoverage: source.coverage,
      state, complete, pages: pages.length, readPages, missingPageCount: missing.length, nextRead: missing[0] && { regionId: missing[0].regionId, offset: missing[0].offset },
      completeTextSessions, imageOpenedSessions: [...new Set(originalReads.map(read => read.sessionId))], imageCallIds: network.map(call => call.callId),
      investigatorSessions: sessions.filter(id => bindings.some(binding => binding.sessionId === id && binding.role === 'investigator')),
      verifierSessions: sessions.filter(id => bindings.some(binding => binding.sessionId === id && binding.role === 'verifier')) }
  })
  const links = sources.flatMap(source => source.links.map(link => {
    const cacheId = domainDigest([caseId, source.id, source.hash, link.url])
    const row = repository.store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tacit_link_access'").get()
      ? repository.store.db.prepare('SELECT value FROM tacit_link_access WHERE id=? AND case_id=?').get(cacheId, caseId) : undefined
    const access = row ? JSON.parse(String(row.value)) as LinkAccess : undefined
    const target = materials.find(material => material.sourceId === access?.materialId)
    const stale = materials.find(material => material.sourceId === source.id)?.state === 'stale_context'
    const state = stale ? 'stale_context' : !access ? 'unattempted' : access.state === 'unknown' ? 'result_unknown'
      : access.coverage === 'permission_required' ? 'permission_required' : access.coverage === 'unreadable' || access.coverage === 'unsupported' ? 'fetch_failed'
      : target?.state === 'stale_context' ? 'stale_context' : !target ? 'snapshot_missing'
      : access.coverage !== 'complete' && target.pages > 0 && target.readPages === target.pages ? 'partial_fetch' : !target.complete ? 'snapshot_unread'
      : access.coverage !== 'complete' ? 'partial_fetch' : 'content_read'
    const id = 'link:' + domainDigest([source.id, source.hash, link.url, link.locator])
    if (state !== 'content_read') gaps.push({ id, sourceId: source.id, title: safeText(source.title), kind: 'link', state,
      reason: ({ unattempted: '只发现了链接，尚未获取内容', result_unknown: '已有读取尝试但结果未知，不能自动重复请求', permission_required: access?.diagnostics?.some(item => item.category === 'document_verification_required') ? '网站要求人工验证，尚未取得正文' : '链接需要登录或授权',
        fetch_failed: '链接访问未取得可用正文', stale_context: '关联快照的上下文已有变更', snapshot_missing: '访问记录未关联可用固定快照',
        snapshot_unread: '已取得关联快照，但正文未完整核读', partial_fetch: '已核读取得内容，但链接获取本身仍不完整' } as Record<string, string>)[state]!,
      nextAction: state === 'stale_context' ? 'revalidate_context' : !access ? 'read_discovered_link' : state === 'snapshot_unread' ? 'read_link_snapshot'
        : state === 'result_unknown' ? 'request_explicit_link_refresh'
        : access.diagnostics?.some(item => item.requiresChange === 'authorization') ? 'authorize_source_then_retry'
        : access.diagnostics?.some(item => item.requiresChange === 'configuration') ? 'repair_access_configuration_then_retry' : 'request_explicit_link_refresh' })
    return { id, sourceId: source.id, locator: link.locator, url: safeText(link.url), materialId: access?.materialId, state,
      diagnostics: access?.diagnostics, attemptId: access?.attemptId, attemptNumber: access?.attemptNumber, fetchedAt: access?.at,
      canRefresh: !!access && ['result_unknown', 'permission_required', 'fetch_failed', 'snapshot_missing', 'partial_fetch'].includes(state)
        && safeText(link.url) === link.url, complete: state === 'content_read' }
  }))
  const summary = { sources: materials.length, textRead: materials.filter(item => item.state === 'text_read').length,
    imagesSent: materials.filter(item => item.state === 'image_sent').length, links: links.length, linksRead: links.filter(item => item.complete).length,
    textUnits: materials.reduce((sum, m) => sum + m.pages, 0), readUnits: materials.reduce((sum, m) => sum + m.readPages, 0),
    extractedTextRead: materials.filter(m => m.pages > 0 && m.readPages === m.pages).length,
    linksUnattempted: links.filter(link => link.state === 'unattempted').length,
    gaps: gaps.length }
  const result = { caseId, scope: { sourceIds: scope.sourceIds ? [...scope.sourceIds].sort() : undefined, sessionId: scope.sessionId }, summary, materials, links, gaps }
  return { ...result, digest: domainDigest(result) }
}
