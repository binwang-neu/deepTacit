/** Ephemeral model projection only: durable history, originals and evidence receipts are never edited. */
import { createHash } from 'node:crypto'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

type Message = GenerateOptions['messages'][number]
export interface ContextProjectionPolicy {
  maxHistoricalImages: number
  maxNavigationEntries: number
  minimumNavigationBytes: number
  coordinatorNavigation: boolean
}
export const DEFAULT_CONTEXT_PROJECTION: Readonly<ContextProjectionPolicy> = Object.freeze({
  maxHistoricalImages: 2, maxNavigationEntries: 12, minimumNavigationBytes: 2000, coordinatorNavigation: false,
})
export interface ContextProjectionReport {
  version: 'navigation-v1'
  compactedEvidenceResults?: number
  compactedCoordinationResults?: number
  omittedCompletedReasoningItems?: number
  omittedCompletedReasoningBytes?: number
  compactedEventHandoffs: number
  compactedMaterialLists: number
  compactedSearchResults: number
  originalToolTextBytes: number
  projectedToolTextBytes: number
  retainedHistoricalImages: number
  omittedHistoricalImages: number
  freshImages: number
  completedHistoryProjection?: 'completed-turns-v1'
  omittedCompletedMessages?: number
  omittedCompletedMessageBytes?: number
  omittedDeclaredImageBytes: number
  deferredReviewPages?: number
  compactedReviewPages?: number
}
const bytes = (value: string) => Buffer.byteLength(value, 'utf8')
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex')
const IMAGE_NOTE = '[DeepTacit 请求投影] 此工具结果的历史图片本轮未附送；原图、持久会话和读取凭据未删除。若本 Session 已在成功模型请求中收到此版本原图并形成观察，可继续使用这些观察与确切读取记录，不要仅因本轮省略而反复加载。省略提示本身不证明已读，也不是视觉证据；其他 Session 的观察不能代替独立核读。仅当本 Session 尚未成功收到原图、需要核读未观察的细节或原图版本变化时，使用 tacit_image 加载相应原图；无法判断则明确保留缺口。'
const NAVIGATION_NOTE = 'Historical navigation summary only, not source evidence or coverage proof. The full original result remains in the durable Session. Page tacit_materials or repeat tacit_search, then use tacit_read before citing.'
const stringField = (value: unknown, max = 200) => typeof value === 'string' && value.length <= max ? value : undefined
const titleField = (value: unknown) => typeof value === 'string' ? value.slice(0, 160) : undefined
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Keep one complete exact handoff in context, even when it spans more than eight tool results.
 * Reverse coverage removes repeated/overlapping reads, never the only copy of a page.
 * Groups include the immutable digest and view, so different revisions cannot fill each other's gaps.
 */
function handoffRetention(messages: GenerateOptions['messages'], names: Map<string, string>, argumentsByCall: Map<string, string>) {
  const pages = new Map<number, { duplicate: boolean; digest: string; view: string; offset: number; end: number }>()
  const coverage = new Map<string, { start: number; end: number }[]>()
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role !== 'tool' || message.isError) continue
    try {
      const value = JSON.parse(message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
      const args = JSON.parse(argumentsByCall.get(message.source.callId) ?? '{}')
      if (!object(value) || value.schema !== 'deeptacit.handoff-page.v1' || typeof value.digest !== 'string'
        || !/^[a-f0-9]{64}$/.test(value.digest) || typeof value.text !== 'string'
        || !Number.isSafeInteger(value.offset) || !Number.isSafeInteger(value.total) || value.offset < 0
        || value.total < value.offset + value.text.length
        || value.nextOffset !== (value.offset + value.text.length < value.total ? value.offset + value.text.length : null)) continue
      const view = typeof args.view === 'string' ? args.view : 'default'
      const key = JSON.stringify([names.get(message.source.callId), view, value.digest, value.total])
      const spans = coverage.get(key) ?? [], end = value.offset + value.text.length
      const duplicate = spans.some(span => span.start <= value.offset && span.end >= end)
      pages.set(index, { duplicate, digest: value.digest, view, offset: value.offset, end })
      if (duplicate) continue
      spans.push({ start: value.offset, end }); spans.sort((a, b) => a.start - b.start)
      const merged: typeof spans = []
      for (const span of spans) {
        const last = merged.at(-1)
        if (last && last.end >= span.start) last.end = Math.max(last.end, span.end)
        else merged.push({ ...span })
      }
      coverage.set(key, merged)
    } catch { /* Non-page tool output is handled by its existing projection policy. */ }
  }
  return pages
}

function compactNavigation(name: string | undefined, text: string, policy: ContextProjectionPolicy): { text: string; kind: 'materials' | 'search' | 'event' } | undefined {
  if (!['tacit_materials', 'tacit_search', 'tacit_event'].includes(name ?? '') || bytes(text) < policy.minimumNavigationBytes) return
  const common = { contextProjection: { kind: 'navigation', version: 1 }, originalBytes: bytes(text), originalDigest: fingerprint(text), notice: NAVIGATION_NOTE }
  let value: unknown
  try { value = JSON.parse(text) } catch {
    // Older native renderers may have length-clipped a huge index. Never invent a partial JSON summary or source count.
    if (name !== 'tacit_event' && (name !== 'tacit_materials' || !/^\s*\{\s*"materials"\s*:/.test(text))) return
    const replacement = JSON.stringify({ ...common, tool: name, originalWasInvalidJson: true, materialsNotEnumerated: true,
      warning: 'The historical index was not valid JSON; no source count, completeness or evidence is inferred. Reload the authorized paged index.',
      retrieval: { tool: name, arguments: name === 'tacit_event' ? 'Repeat tacit_event with the original eventId from its paired call' : { offset: 0, limit: 20 } } })
    return bytes(replacement) < bytes(text) ? { text: replacement, kind: name === 'tacit_event' ? 'event' : 'materials' } : undefined
  }
  if (!object(value) || value.error) return
  let projected: Record<string, unknown>, kind: 'materials' | 'search' | 'event'
  if (name === 'tacit_event' && object(value.event)) {
    kind = 'event'
    projected = { ...common, tool: name, event: value.event, revisionId: value.revision?.id, detailsOmitted: true,
      notice: 'Historical event navigation only. Re-read tacit_event for current routing, authorization and exact outcome. Never infer successful verification from this summary.',
      retrieval: { tool: name, arguments: { eventId: value.event.id } } }
  } else if (name === 'tacit_materials' && Array.isArray(value.materials) && value.materials.every(object)) {
    kind = 'materials'
    projected = { ...common, tool: name, totalInOriginalResult: value.materials.length,
      omittedEntries: Math.max(0, value.materials.length - policy.maxNavigationEntries),
      materials: value.materials.slice(0, policy.maxNavigationEntries).map(item => ({ id: stringField(item.id), title: titleField(item.title), titleTruncated: typeof item.title === 'string' && item.title.length > 160,
        kind: stringField(item.kind, 40), coverage: stringField(item.coverage, 40), historical: typeof item.historical === 'boolean' ? item.historical : undefined,
        supersededBy: Array.isArray(item.supersededBy) ? item.supersededBy.slice(0, 4).map(value => stringField(value)).filter(value => value !== undefined) : undefined,
        needsRevalidation: typeof item.needsRevalidation === 'boolean' ? item.needsRevalidation : undefined,
        regionCount: Number.isSafeInteger(item.regionCount) && item.regionCount >= 0 ? item.regionCount : Array.isArray(item.regions) ? item.regions.length : undefined,
        regions: Array.isArray(item.regions) ? item.regions.slice(0, 2).filter(object).map(region => ({ id: stringField(region.id), locator: stringField(region.locator) })) : [],
        warningCount: Array.isArray(item.warnings) ? item.warnings.length : undefined,
        linkCount: Array.isArray(item.links) ? item.links.length : undefined, imageCount: Array.isArray(item.images) ? item.images.length : undefined,
        detailsOmitted: true })),
      retrieval: { tool: 'tacit_materials', arguments: { offset: 0, limit: 20 }, sourceRegionPaging: 'sourceId + regionOffset + regionLimit' } }
  } else if (name === 'tacit_search' && Array.isArray(value.matches) && value.matches.every(object)) {
    kind = 'search'
    projected = { ...common, tool: name, totalInOriginalResult: value.matches.length,
      omittedEntries: Math.max(0, value.matches.length - policy.maxNavigationEntries), excerptsOmitted: true,
      matches: value.matches.slice(0, policy.maxNavigationEntries).map(item => ({ sourceId: stringField(item.sourceId), regionId: stringField(item.regionId),
        locator: stringField(item.locator), ...(typeof item.locator === 'string' && item.locator.length > 200 ? { locatorOmitted: true } : {}),
        offset: Number.isSafeInteger(item.offset) && item.offset >= 0 ? item.offset : undefined })) }
  } else return
  const result = JSON.stringify(projected)
  return bytes(result) < bytes(text) ? { text: result, kind } : undefined
}

/** Coordinator-only navigation/receipts. Never turn a previous write into a retry instruction. */
function compactCoordination(name: string | undefined, text: string, args: Record<string, unknown>, latestEventId: string | undefined,
  minimumBytes: number): string | undefined {
  if (bytes(text) < minimumBytes || !['tacit_event', 'tacit_delegation', 'tacit_advance', 'tacit_impact', 'tacit_route', 'tacit_publish'].includes(name ?? '')) return
  try {
    const value = JSON.parse(text)
    if (!object(value) || value.error) return
    const eventId = stringField(args.eventId)
    const page = name === 'tacit_event' || name === 'tacit_delegation'
    if (page && (!eventId || eventId === latestEventId || value.schema !== 'deeptacit.handoff-page.v1')) return
    if (name === 'tacit_impact' && (!eventId || !Array.isArray(value.objects))) return
    if (['tacit_route', 'tacit_publish'].includes(name ?? '') && !stringField(value.id)) return
    if (name === 'tacit_advance' && !stringField(value.messageRevisionId)) return
    const mutation = name === 'tacit_route' || name === 'tacit_publish' || name === 'tacit_advance'
    const result = JSON.stringify({ contextProjection: { kind: mutation ? 'historical-mutation-receipt' : 'historical-coordination-pointer', version: 1 },
      tool: name, originalDigest: fingerprint(text), originalBytes: bytes(text),
      ...(mutation ? { receipt: { id: value.id ?? value.messageRevisionId, kind: stringField(value.kind), revision: value.revision, digest: stringField(value.digest),
        caseId: stringField(value.caseId), objectId: stringField(value.objectId), triggerId: stringField(args.triggerId), candidateRevisionId: stringField(args.candidateRevisionId) } } : {}),
      ...(page ? { page: { digest: value.digest, offset: value.offset, total: value.total, nextOffset: value.nextOffset } } : {}),
      ...(!mutation ? { retrieval: { tool: name, arguments: args } } : name === 'tacit_route' && stringField(args.triggerId)
        ? { retrieval: { tool: 'tacit_event', arguments: { eventId: args.triggerId } } }
        : name === 'tacit_advance' && eventId ? { retrieval: { tool: 'tacit_delegation', arguments: { eventId } } } : {}),
      notice: mutation ? 'Historical already-executed mutation receipt only. Do not repeat this write. Re-read current event/task state before acting. Full result and durable history remain unchanged; this is not current verification or approval.'
        : 'Historical coordinator navigation only, not source evidence or current task state. Re-read the exact event/page with these arguments before routing or judging. Durable history and evidence receipts remain unchanged.' })
    return bytes(result) < bytes(text) ? result : undefined
  } catch { return }
}

/** Drop complete old coordinator exchanges only from the request projection. Keep all human messages,
 * current-turn work, recent tool pairs, unpaired calls, and retained images. Domain tools remain authoritative. */
function completedCoordinatorHistory(messages: GenerateOptions['messages'], cutoff: number, report: ContextProjectionReport) {
  if (cutoff <= 0) return messages
  const resultPositions = new Map<string, number>()
  messages.forEach((message, index) => { if (message.role === 'tool') resultPositions.set(message.source.callId, index) })
  const omitted = new Set<number>()
  for (let index = 0; index < cutoff; index++) {
    const message = messages[index]!
    if (message.role === 'user' && message.source?.kind === 'dsh-superagent') omitted.add(index)
    if (message.role !== 'assistant' || message.content.some(block => block.type === 'image' || block.type === 'file')) continue
    const calls = message.content.filter(block => block.type === 'tool-call')
    const positions = calls.map(call => resultPositions.get(call.id))
    // A parallel group is atomic; never strand a call/output or remove unread/fresh evidence.
    if (positions.some(position => position === undefined || position >= cutoff
      || messages[position]!.content.some(block => block.type === 'image' || block.type === 'file'))) continue
    omitted.add(index)
    positions.forEach(position => omitted.add(position!))
  }
  if (!omitted.size) return messages
  const indices = [...omitted].sort((a, b) => a - b)
  const originals = indices.map(index => messages[index]!)
  report.completedHistoryProjection = 'completed-turns-v1'
  report.omittedCompletedMessages = originals.length
  report.omittedCompletedMessageBytes = bytes(JSON.stringify(originals))
  for (const message of originals) if (message.role === 'tool') report.projectedToolTextBytes -= bytes(message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
  const pointer = createUserMessage({ source: { kind: 'dsh-superagent' }, content: [{ type: 'text', text: JSON.stringify({
    contextProjection: { kind: 'completed-coordinator-history-pointer', version: 1 },
    omittedMessages: originals.length, originalDigest: fingerprint(JSON.stringify(originals)),
    notice: 'Completed historical coordination exchanges were omitted from this request only. Full durable Session, original human instructions, failures, charges, authorizations and domain revisions are unchanged. This pointer is not source evidence, a current task result or new permission. Re-read current delegated goal, task state and exact revisions with the authorized domain tools before acting; do not repeat historical writes. Current-turn work and recent tool pairs remain below.',
  }) }] })
  const first = indices[0]!
  return messages.flatMap((message, index) => index === first ? [pointer] : omitted.has(index) ? [] : [message])
}

/** Preserve every retained message/tool pair. Coordinator replay omits reasoning from completed turns;
 * current-turn reasoning and all original outputs remain in the durable Harness Session. */
export function projectProviderContext(messages: GenerateOptions['messages'], overrides: Partial<ContextProjectionPolicy> = {}): {
  messages: GenerateOptions['messages']; report: ContextProjectionReport
} {
  const policy = { ...DEFAULT_CONTEXT_PROJECTION, ...overrides }
  if (!Number.isSafeInteger(policy.maxHistoricalImages) || policy.maxHistoricalImages < 0 || policy.maxHistoricalImages > 8
    || !Number.isSafeInteger(policy.maxNavigationEntries) || policy.maxNavigationEntries < 1 || policy.maxNavigationEntries > 50
    || typeof policy.coordinatorNavigation !== 'boolean'
    || !Number.isSafeInteger(policy.minimumNavigationBytes) || policy.minimumNavigationBytes < 256 || policy.minimumNavigationBytes > 1000000)
    throw new Error('Invalid context projection policy')
  const report: ContextProjectionReport = { version: 'navigation-v1', compactedEventHandoffs: 0, compactedMaterialLists: 0, compactedSearchResults: 0,
    originalToolTextBytes: 0, projectedToolTextBytes: 0, retainedHistoricalImages: 0, omittedHistoricalImages: 0, freshImages: 0, omittedDeclaredImageBytes: 0 }
  let lastAssistant = -1
  let lastUser = -1
  const names = new Map<string, string>()
  const argumentsByCall = new Map<string, string>()
  const toolPositions = messages.flatMap((message, index) => message.role === 'tool' ? [index] : [])
  const recentToolBoundary = toolPositions.at(-8) ?? -1
  const historicalImages: { message: number; block: number; identity: string }[] = []
  for (let index = 0; index < messages.length; index++) {
    if (messages[index]!.role === 'assistant') lastAssistant = index
    if (messages[index]!.role === 'user') lastUser = index
  }
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    for (const block of message.content) if (block.type === 'tool-call') { names.set(block.id, block.name); argumentsByCall.set(block.id, block.arguments) }
    // Do not drop user images or any fresh image returned after the most recent model tool call.
    if (message.role === 'tool' && index <= lastAssistant) message.content.forEach((block, position) => {
      if (block.type === 'image') historicalImages.push({ message: index, block: position,
        identity: JSON.stringify(block.attachment) })
    })
    else report.freshImages += message.content.filter(block => block.type === 'image').length
  }
  // Repeated reads of the same immutable attachment must not evict other originals
  // from the comparison window. Retain the latest copy of each attachment.
  const retained = new Set<string>(), omitted = new Set<string>()
  for (const item of [...historicalImages].reverse()) {
    if (retained.has(item.identity) || retained.size >= policy.maxHistoricalImages) omitted.add(item.message + ':' + item.block)
    else retained.add(item.identity)
  }
  report.retainedHistoricalImages = historicalImages.length - omitted.size
  report.omittedHistoricalImages = omitted.size
  const handoffs = handoffRetention(messages, names, argumentsByCall)
  const latestEventId = messages.toReversed().flatMap(message => {
    if (message.role !== 'tool' || message.isError || !['tacit_event', 'tacit_delegation'].includes(names.get(message.source.callId) ?? '')) return []
    try { const args = JSON.parse(argumentsByCall.get(message.source.callId) ?? '{}'); return stringField(args.eventId) ? [args.eventId as string] : [] } catch { return [] }
  })[0]
  let freshReviewBytes = 0
  const projected = messages.map((message, index): Message => {
    if (policy.coordinatorNavigation && message.role === 'assistant' && index < lastUser) {
      const replay = message.source.replayState as { response?: { protocol?: string; envelope?: Record<string, any> } } | undefined
      const envelope = replay?.response?.envelope
      if (replay?.response?.protocol === 'responses' && Array.isArray(envelope?.responses_output)) {
        const reasoning = envelope.responses_output.filter(item => item?.type === 'reasoning')
        if (reasoning.length) {
          report.omittedCompletedReasoningItems = (report.omittedCompletedReasoningItems ?? 0) + reasoning.length
          report.omittedCompletedReasoningBytes = (report.omittedCompletedReasoningBytes ?? 0) + bytes(JSON.stringify(reasoning))
          return { ...message, source: { ...message.source, replayState: { ...replay, response: { ...replay.response,
            envelope: { ...envelope, responses_output: envelope.responses_output.filter(item => item?.type !== 'reasoning') } } } } }
        }
      }
    }
    if (message.role !== 'tool') return message
    const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    report.originalToolTextBytes += bytes(text)
    let compacted: { text: string; kind: 'materials' | 'search' | 'event' | 'evidence' } | undefined = index <= lastAssistant && !message.isError ? compactNavigation(names.get(message.source.callId), text, policy) : undefined
    const name = names.get(message.source.callId)
    const handoff = handoffs.get(index)
    if (!message.isError && handoff && ['tacit_skill_check_context', 'tacit_skill_judgment_context'].includes(name ?? '')) {
      const historical = index <= lastAssistant && index < recentToolBoundary
      // A model can ask for dozens of exact pages in one parallel tool step.
      // Send a bounded batch, with explicit reload pointers for the rest. Only
      // unchanged pages reaching a settled call earn independent read receipts.
      const deferred = index > lastAssistant && freshReviewBytes > 0 && freshReviewBytes + bytes(text) > 48000
      if (historical || deferred) {
        compacted = { kind: 'evidence', text: JSON.stringify({ contextProjection: { kind: deferred ? 'deferred-review-page' : 'historical-review-page', version: 1 },
          tool: name, digest: handoff.digest, offset: handoff.offset, end: handoff.end,
          originalDigest: fingerprint(text), originalBytes: bytes(text),
          retrieval: { tool: name, arguments: deferred ? JSON.parse(argumentsByCall.get(message.source.callId) ?? '{}') : { view: 'summary' } },
          ...(!deferred ? { detailRetrieval: { tool: name, arguments: JSON.parse(argumentsByCall.get(message.source.callId) ?? '{}') } } : {}),
          notice: deferred ? 'This page has NOT been delivered in full in this model request and does not count as read. Process the full pages provided now, then reload these exact arguments in a small batch (at most two pages). Do not restart completed pagination or claim review coverage from this pointer.'
            : 'Earlier exact review page omitted from this request only; durable history is unchanged. Omission does NOT mean the page is unread. First use retrieval (summary) for this Session\'s settled delivery progress and first missing page; do not traverse historical pointers to restart pagination. Use detailRetrieval only when exact details are needed for a specific judgment. Unknown calls never count as successful reading. Coverage does not prove understanding or a verdict.' }) }
        if (deferred) report.deferredReviewPages = (report.deferredReviewPages ?? 0) + 1
        else report.compactedReviewPages = (report.compactedReviewPages ?? 0) + 1
      } else if (index > lastAssistant) freshReviewBytes += bytes(text)
    }
    let coordination: string | undefined
    if (policy.coordinatorNavigation && !message.isError && index <= lastAssistant && index < recentToolBoundary) {
      try { coordination = compactCoordination(name, text, JSON.parse(argumentsByCall.get(message.source.callId) ?? '{}'), latestEventId, policy.minimumNavigationBytes) } catch { /* Preserve invalid arguments. */ }
    }
    if (coordination) {
      compacted = { kind: 'evidence', text: coordination }
      report.compactedCoordinationResults = (report.compactedCoordinationResults ?? 0) + 1
    }
    if (!coordination && !compacted && handoff?.duplicate && index <= lastAssistant) {
      compacted = { kind: 'evidence', text: JSON.stringify({ contextProjection: { kind: 'duplicate-handoff-pointer', version: 1 },
        tool: name, ...handoff, originalDigest: fingerprint(text), originalBytes: bytes(text),
        notice: 'This repeated immutable page is covered by later exact pages retained in this same request. Use those pages; do not restart pagination. Durable history is unchanged. Handoff content is not original evidence.' }) }
      report.compactedEvidenceResults = (report.compactedEvidenceResults ?? 0) + 1
    }
    if (!handoff && !compacted && !message.isError && index <= lastAssistant && index < recentToolBoundary && bytes(text) > 4000
      && ['tacit_read', 'tacit_candidate', 'tacit_work_graph', 'tacit_skill_context'].includes(name ?? '')) {
      try {
        const original = JSON.parse(text), args = JSON.parse(argumentsByCall.get(message.source.callId) ?? '{}')
        if (original && !original.error) {
          compacted = { kind: 'evidence', text: JSON.stringify({ contextProjection: { kind: 'historical-evidence-pointer', version: 1 },
            tool: name, originalDigest: fingerprint(text), originalBytes: bytes(text),
            retrieval: { tool: name, arguments: args },
            notice: 'Earlier read result omitted from this request only. Original output and read receipt remain in the durable Session. Re-read with these arguments for exact quotes, revision IDs, verification or submission; this pointer is not source evidence.' }) }
          report.compactedEvidenceResults = (report.compactedEvidenceResults ?? 0) + 1
        }
      } catch { /* Preserve unparseable/error output; do not invent a source pointer. */ }
    }
    if (compacted?.kind === 'event') report.compactedEventHandoffs++
    if (compacted?.kind === 'materials') report.compactedMaterialLists++
    if (compacted?.kind === 'search') report.compactedSearchResults++
    let replaced = false, dropped = false
    const content: typeof message.content[number][] = []
    for (let position = 0; position < message.content.length; position++) {
      const block = message.content[position]!
      if (omitted.has(index + ':' + position)) {
        dropped = true
        if (block.type === 'image' && Number.isSafeInteger(block.attachment.bytes) && block.attachment.bytes > 0)
          report.omittedDeclaredImageBytes += block.attachment.bytes
        continue
      }
      if (compacted && block.type === 'text') {
        if (!replaced) { content.push({ type: 'text', text: compacted.text }); replaced = true }
      } else content.push(block)
    }
    if (dropped) content.push({ type: 'text', text: IMAGE_NOTE })
    report.projectedToolTextBytes += bytes(content.filter(block => block.type === 'text').map(block => block.text).join('\n'))
    return compacted || dropped ? { ...message, content } : message
  })
  return { messages: policy.coordinatorNavigation ? completedCoordinatorHistory(projected, Math.min(lastUser, recentToolBoundary), report) : projected, report }
}
