/** Evidence returned by a tool must also reach an attributed successful model request. */
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { DomainRepository } from '../domain/repository.ts'
import { domainDigest, canonical } from '../domain/repository.ts'
import type { DomainToolContext } from '../domain/contracts.ts'
import type { Material } from '../execution/types.ts'
import { safeText } from '../data-policy.ts'
import { BudgetLedger, type CallReservation } from '../domain/budget.ts'
import { readTaskResource, taskWorkspace } from './task-workspace.ts'

interface Delivery { sessionId: string; requestRevisionId: string; callId: string; toolCallId: string; contentDigest: string;
  kind: 'context' | 'context_page' | 'evidence'; contextDigest?: string; total?: number; length?: number; sourceId?: string; materialRevisionId?: string; regionId?: string; offset?: number; imageHash?: string }
export function observeSkillReviewInput(repository: DomainRepository, callId: string, options: GenerateOptions,
  outbound: { toolCallId: string; text: string }[], expectedContext: (binding: DomainToolContext) => unknown) {
  if (!options.sessionId) return
  const row = repository.store.db.prepare('SELECT value FROM tacit_task_binding WHERE session_id=? ORDER BY rowid DESC LIMIT 1').get(options.sessionId)
  if (!row) return
  const role = (JSON.parse(String(row.value)) as DomainToolContext).role
  if (!['skill_checker', 'skill_judge'].includes(role)) return
  const binding = repository.context(options.sessionId, 'review-delivery', role === 'skill_checker' ? 'check_skill' : 'judge_skill')
  const call = new BudgetLedger(repository.store).call(callId)
  if (call?.sessionId !== binding.sessionId || call.ticketId !== binding.ticketId) throw new Error('Review delivery needs an attributed model call')
  const expected = expectedContext(binding)
  for (const message of options.messages) if (message.role === 'tool') {
    const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    const contentDigest = domainDigest(text), toolCallId = message.source.callId
    if (!outbound.some(item => item.toolCallId === toolCallId && item.text === text)) continue
    let value: Record<string, unknown>; try { value = JSON.parse(text) } catch { continue }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    let details: Pick<Delivery, 'kind' | 'sourceId' | 'materialRevisionId' | 'regionId' | 'offset' | 'contextDigest' | 'total' | 'length' | 'imageHash'> | undefined
    if (canonical(value) === canonical(expected)) details = { kind: 'context' }
    else if (value.schema === 'deeptacit.handoff-page.v1' && value.digest === domainDigest(expected)
      && typeof value.text === 'string' && Number.isSafeInteger(value.offset) && Number(value.offset) >= 0) {
      const serialized = JSON.stringify(expected), offset = Number(value.offset), end = offset + value.text.length
      if (value.total === serialized.length && end <= serialized.length && value.text.length > 0
        && value.text === serialized.slice(offset, end) && value.nextOffset === (end < serialized.length ? end : null))
        details = { kind: 'context_page', contextDigest: String(value.digest), total: serialized.length, offset, length: value.text.length }
    }
    else if (role === 'skill_judge' && (expected as { schema?: string }).schema === 'deeptacit.task-comparison-review.v1'
      && typeof value.workspaceRevisionId === 'string' && typeof value.path === 'string'
      && value.workspaceRevisionId === (expected as { taskWorkspace: { revisionId: string } }).taskWorkspace.revisionId) {
      if (typeof value.text === 'string' && typeof value.offset === 'number'
        && canonical(value) === canonical(readTaskResource(repository, binding.caseId, value.workspaceRevisionId, value.path, value.offset)))
        details = { kind: 'evidence', sourceId: value.workspaceRevisionId, materialRevisionId: value.workspaceRevisionId, regionId: value.path, offset: value.offset }
      const imageHash = (value.image as { attachmentId?: string } | undefined)?.attachmentId?.replace(/^sha256:/, '')
      const file = taskWorkspace(repository, binding.caseId, value.workspaceRevisionId).value.files.find(file => file.path === value.path)
      if (imageHash && call.request?.imageHashes?.includes(imageHash) && file?.material.hash === value.originalHash)
        details = { kind: 'evidence', sourceId: value.workspaceRevisionId, materialRevisionId: value.workspaceRevisionId,
          regionId: value.path + (typeof value.seconds === 'number' ? '@' + value.seconds : ''), imageHash }
    }
    else if (role === 'skill_checker' && typeof value.sourceId === 'string' && typeof value.regionId === 'string' && typeof value.text === 'string') {
      const revision = typeof value.materialRevisionId === 'string' ? repository.revision(value.materialRevisionId) : repository.latest(binding.caseId, value.sourceId)
      const source = revision?.kind === 'material' && revision.caseId === binding.caseId ? revision.value as Material : undefined
      const region = source?.regions?.find(item => item.id === value.regionId)
      if (!source || !region || source.hash !== value.sourceHash || region.locator !== value.locator
        || !repository.sourceAllowed(binding.mandateId, source.id, new Set(), binding.sourceIds)) continue
      for (let offset = 0; offset < Math.max(1, region.text.length); offset += 8000) {
        const page = region.text.slice(offset, offset + 8000), locator = region.text.length <= 8000 ? region.locator : region.locator + ':' + offset
        if (value.nextOffset === (offset + 8000 < region.text.length ? offset + 8000 : null) && value.text === safeText(page) && safeText(page) === page && repository.hasRead(binding, source.id, locator, domainDigest(page)))
          details = { kind: 'evidence', materialRevisionId: revision!.id, sourceId: source.id, regionId: region.id, offset }
      }
    }
    if (details) {
      const delivery: Delivery = { sessionId: binding.sessionId, requestRevisionId: binding.skillReviewRequestRevisionId!, callId, toolCallId, contentDigest, ...details }
      repository.store.db.prepare('INSERT OR IGNORE INTO tacit_skill_review_delivery VALUES(?,?,?)')
        .run(domainDigest(delivery), binding.sessionId, canonical(delivery))
    }
  }
}
export function skillReviewDeliveries(repository: DomainRepository, binding: DomainToolContext) {
  new BudgetLedger(repository.store) // Preserve initialization for new/offline repositories.
  // Read the ledger's atomic state column, rather than decode the potentially
  // multi-megabyte model request once per delivery. Missing calls still cannot
  // satisfy a receipt, and every invocation observes the current ledger state.
  return repository.store.db.prepare(`SELECT delivery.value, call.state AS call_state
    FROM tacit_skill_review_delivery AS delivery
    LEFT JOIN tacit_model_call AS call ON call.id=json_extract(delivery.value,'$.callId')
    WHERE delivery.session_id=? ORDER BY delivery.rowid`).all(binding.sessionId)
    .map(row => ({ ...JSON.parse(String(row.value)) as Delivery,
      callState: (row.call_state ?? 'missing') as CallReservation['state'] | 'missing' }))
    .filter(item => item.requestRevisionId === binding.skillReviewRequestRevisionId)
}
/** Read-only transport coverage, never a claim that the reviewer understood or verified the content. */
export function skillReviewContextProgress(repository: DomainRepository, binding: DomainToolContext, expected: unknown) {
  const digest = domainDigest(expected), total = JSON.stringify(expected).length
  const deliveries = skillReviewDeliveries(repository, binding).filter(item => item.callState === 'settled')
  const full = deliveries.some(item => item.kind === 'context' && item.contentDigest === domainDigest(JSON.stringify(expected)))
  const ranges: { start: number; end: number }[] = []
  for (const page of deliveries.filter(item => item.kind === 'context_page' && item.contextDigest === digest && item.total === total)
    .sort((a, b) => a.offset! - b.offset!)) {
    const start = page.offset!, end = start + page.length!, previous = ranges.at(-1)
    if (previous && start <= previous.end) previous.end = Math.max(previous.end, end)
    else ranges.push({ start, end })
  }
  const covered = full ? total : ranges.reduce((sum, range) => sum + range.end - range.start, 0)
  const nextOffset = full || covered === total ? null : ranges[0]?.start === 0 ? ranges[0].end : 0
  return { digest, total, covered, complete: nextOffset === null, nextOffset, unit: 'UTF-16 code units',
    basis: 'Exact content delivered to settled model calls in this Session and review request; not understanding or a verdict.' }
}
export function requireReviewContext(repository: DomainRepository, binding: DomainToolContext) {
  const deliveries = skillReviewDeliveries(repository, binding).filter(item => item.callState === 'settled')
  if (deliveries.some(item => item.kind === 'context')) return
  for (const digest of new Set(deliveries.filter(item => item.kind === 'context_page').map(item => item.contextDigest))) {
    const pages = deliveries.filter(item => item.kind === 'context_page' && item.contextDigest === digest).sort((a, b) => a.offset! - b.offset!)
    let covered = 0
    for (const page of pages) {
      if (page.offset! > covered) break
      covered = Math.max(covered, page.offset! + page.length!)
    }
    if (pages.length && pages[0]!.total! > 0 && covered === pages[0]!.total) return
  }
  throw new Error('The exact independent review context has not reached a successful model request')
}
