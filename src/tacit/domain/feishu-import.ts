/** Explicit message import reuses the ordinary case command / Source / Effects path.
 * Staging files are immutable originals and acquisition receipts, never knowledge authority.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, extname } from 'node:path'
import { FeishuAnchorSchema, FeishuMessageReader, type FeishuMessageSnapshot, type FeishuMessageResource } from '../execution/feishu-messages.ts'
import { bytesHash } from '../ingest/index.ts'
import { discoverLinks } from '../ingest/discovery.ts'
import type { Material, Region } from '../execution/types.ts'
import { serverFeishuOptions, linkRetry } from './link-access.ts'
import { safeRegions } from '../data-policy.ts'
import { domainDigest } from './repository.ts'
import { linkDiagnostic } from '../execution/links.ts'
import { LinkFailure } from '../execution/link-network.ts'
export function feishuImportAnchor(value: string) {
  const match = /^feishu(?:-chat)?:(oc_[A-Za-z0-9_-]+):(om_[A-Za-z0-9_-]+)$/.exec(value.trim())
  if (!match) throw new Error('Use an explicitly authorized feishu:<chatId>:<messageId> anchor; message links alone do not grant server access')
  return FeishuAnchorSchema.parse({ chatId: match[1], messageId: match[2] })
}
export interface FeishuHistoryProgress {
  verified?: () => void
  messages?: (processed: number, total: number) => void
  coverage?: (result: { failedMessages: number; partial: boolean; permissionRequired: boolean }) => void
  parsing?: () => void
}
/** A connection grants a conversation, whereas feishu: remains a single message closure. */
export async function importFeishuConversation(value: string, state: string, signal: AbortSignal, progress?: FeishuHistoryProgress) {
  if (!value.startsWith('feishu-chat:')) throw new Error('Explicit conversation authorization required')
  const anchor = feishuImportAnchor(value), reader = new FeishuMessageReader(serverFeishuOptions(state).options)
  const history = await reader.history(anchor, signal, 10, progress?.verified)
  const diagnostic = (content: string) => { try { return /^DeepTacit 连接测试 [a-f0-9]{24}$/.test(JSON.parse(content).text?.trim() ?? '') } catch { return false } }
  const messages = history.messages.filter(item => !item.deleted && item.sender?.sender_type !== 'app' && item.sender?.sender_type !== 'bot' && !diagnostic(item.body?.content ?? ''))
  const warnings = history.warnings.slice(), attempts: object[] = [], imported: Material[] = []
  // Bound acquisition in the existing command, not an independent retry/scheduling loop.
  if (messages.length > 100) warnings.push('本次展开前100条业务消息，其余消息仅保留在索引中，尚未展开。')
  const blobs = join(state, 'blobs'); mkdirSync(blobs, { recursive: true, mode: 0o700 })
  const file = fixed(blobs, Buffer.from(JSON.stringify({ schema: 'deeptacit.feishu-chat-snapshot.v1', anchor,
    messages: history.messages, partial: history.partial, ...(history.unavailable ? { unavailable: history.unavailable } : {}), warnings })), 'json')
  const source: Material = { ...file, title: '飞书会话 · 消息与转发索引', kind: 'json', paths: ['feishu-chat://' + anchor.chatId],
    importedAt: new Date().toISOString(), parents: [], regions: [], warnings, coverage: history.unavailable ? 'permission_required' : 'partial', attachments: [], images: [], links: [],
    remote: { version: 1, provider: 'feishu', ...anchor } }
  let totalBytes = 0
  const selected = messages.slice(0, 100)
  progress?.messages?.(0, selected.length)
  for (const [index, message] of selected.entries()) {
    signal.throwIfAborted()
    try {
      const result = await importFeishuMessage('feishu:' + anchor.chatId + ':' + message.message_id, state, signal)
      for (const material of result.materials) {
        totalBytes += readFileSync(material.blob!).byteLength
        if (totalBytes > 500_000_000) throw new LinkFailure('parse', 'conversation_resource_size_limit')
        const parent = { sourceId: source.id, locator: 'message:' + message.message_id }
        if (!material.parents.length) material.parents.push(parent)
        const existing = imported.find(item => item.id === material.id)
        if (existing) for (const relation of material.parents) { if (!existing.parents.some(item => item.sourceId === relation.sourceId && item.locator === relation.locator)) existing.parents.push(relation) }
        else imported.push(material)
      }
      attempts.push({ messageId: message.message_id, state: 'acquired', sourceId: result.report.sourceId, reportPath: result.reportPath })
    } catch (error) {
      signal.throwIfAborted()
      const diagnostic = linkDiagnostic(error)
      attempts.push({ messageId: message.message_id, state: 'failed', diagnostic })
      warnings.push('消息未展开：' + message.message_id + '；' + diagnostic.category)
      if (diagnostic.category === 'conversation_resource_size_limit') break
    }
    progress?.messages?.(index + 1, selected.length)
  }
  source.regions = safeRegions([{ id: 'conversation-index', locator: 'conversation-index', text: JSON.stringify({
    scope: '仅当前授权会话；索引不是消息正文核读回执；测试消息不构成业务依据', partial: history.partial, ...(history.unavailable ? { unavailable: history.unavailable } : {}), messages: messages.map(item => ({
      messageId: item.message_id, type: item.msg_type, at: item.create_time })), attempts, warnings }, null, 2) }])
  const report = { version: 1, anchor, scope: 'conversation', sourceId: source.id, sourceHash: source.hash,
    at: source.importedAt, messages: history.messages.length, businessMessages: messages.length, partial: history.partial, ...(history.unavailable ? { historyUnavailable: history.unavailable } : {}),
    attempts, warnings, modelRead: false }
  const cache = join(state, 'imports', 'feishu', domainDigest(['conversation', anchor])); mkdirSync(cache, { recursive: true, mode: 0o700 })
  const reportPath = join(cache, 'import-' + domainDigest(report) + '.json')
  writeFileSync(reportPath, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  progress?.coverage?.({ failedMessages: attempts.filter(item => 'state' in item && item.state === 'failed').length,
    partial: history.partial || messages.length > 100 || attempts.length < selected.length, permissionRequired: !!history.unavailable })
  return { materials: [source, ...imported], report, reportPath }
}
const mimeKinds: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf',
  'application/zip': 'zip', 'application/x-zip-compressed': 'zip' }
/** Region identity denotes an occurrence, while messageKey retains the original identity. */
export function feishuMessageRegions(messages: FeishuMessageSnapshot['messages']): Region[] {
  const counts = new Map<string, number>(), occurrences = new Map<string, number>()
  for (const message of messages) counts.set(message.message_id, (counts.get(message.message_id) ?? 0) + 1)
  return messages.map(message => {
    const occurrence = (occurrences.get(message.message_id) ?? 0) + 1
    occurrences.set(message.message_id, occurrence)
    const suffix = counts.get(message.message_id)! > 1 ? ':occurrence:' + occurrence : ''
    const text = message.deleted ? '[原消息已删除]' : message.body?.content ?? (message.msg_type === 'merge_forward' ? '[合并转发容器，见关联原消息]' : '[正文未返回]')
    return { id: message.message_id + suffix, locator: 'message:' + message.message_id + suffix, text,
      messageKey: message.message_id, ...(message.sender ? { speaker: message.sender.id } : {}),
      ...(message.create_time && /^\d+$/.test(message.create_time) ? { businessTime: new Date(Number(message.create_time)).toISOString() } : {}) }
  })
}
function fixed(blobs: string, bytes: Buffer, kind: string) {
  const hash = bytesHash(bytes), blob = join(blobs, hash + '.' + kind)
  if (!existsSync(blob)) writeFileSync(blob, bytes, { flag: 'wx', mode: 0o600 })
  if (bytesHash(readFileSync(blob)) !== hash) throw new Error('Feishu original snapshot digest mismatch')
  return { hash, blob, id: 'material-' + hash + '-' + kind }
}
export async function importFeishuMessage(value: string, state: string, signal: AbortSignal, configuration = serverFeishuOptions(state)) {
  const anchor = feishuImportAnchor(value), reader = new FeishuMessageReader(configuration.options)
  const snapshot = await reader.read(anchor, signal)
  const blobs = join(state, 'blobs'); mkdirSync(blobs, { recursive: true, mode: 0o700 })
  const original = Buffer.from(JSON.stringify({ version: snapshot.version, anchor, messages: snapshot.messages, resources: snapshot.resources, warnings: snapshot.warnings }, null, 2))
  const rootFile = fixed(blobs, original, 'json'), importedAt = new Date().toISOString()
  const source: Material = { ...rootFile, kind: 'json', title: '飞书转发原消息 · ' + anchor.messageId, importedAt,
    paths: ['feishu://' + anchor.chatId + '/' + anchor.messageId], parents: [], coverage: 'partial', regions: [],
    warnings: snapshot.warnings.slice(), attachments: [], images: [], links: [],
    remote: { version: 1, provider: 'feishu', ...anchor } }
  const materials = [source], attempts: object[] = [], downloaded = new Map<string, Material>()
  const cache = join(state, 'imports', 'feishu', domainDigest(anchor)); mkdirSync(cache, { recursive: true, mode: 0o700 })
  // One invocation is bounded; changed authorization can be retried explicitly through
  // another case command. Failed and unknown attempts remain durable; no retry loop.
  if (snapshot.resources.length > 100) source.warnings.push('本次仅获取前100个资源，后续资源仍未尝试。')
  let totalBytes = original.length
  for (const reference of snapshot.resources.slice(0, 100)) {
    signal.throwIfAborted()
    const locator = 'message:' + reference.messageId + '/resource:' + reference.key
    const identity = domainDigest([anchor, reference.type, reference.key]), receipt = join(cache, identity + '.json')
    const cached = existsSync(receipt) ? JSON.parse(readFileSync(receipt, 'utf8')) : undefined
    if (cached?.state === 'unknown') {
      attempts.push({ reference, state: 'unknown', reason: '明确恢复前不重复请求未知资源' }); continue
    }
    if (cached?.state === 'failed') {
      const retry = linkRetry({ sourceId: source.id, url: source.paths[0]!, state: 'recorded', coverage: 'unreadable',
        generation: cached.generation, at: cached.at, attemptNumber: cached.attemptNumber ?? 1, diagnostics: [cached.diagnostic] }, configuration.generation)
      if (!retry.attempt) {
        attempts.push({ reference, state: 'failed', diagnostic: cached.diagnostic, reused: true, retryReason: retry.reason })
        source.warnings.push('资源未取得：' + reference.name + '；' + cached.diagnostic.category)
        if (reference.type === 'file') source.attachments.push({ name: reference.name, locator })
        continue
      }
    }
    const attemptNumber = (cached?.attemptNumber ?? 0) + 1
    try {
      let material = downloaded.get(identity)
      if (!material && cached?.state === 'acquired' && cached.material) {
        const old = cached.material as Material
        // A cache never chooses an arbitrary filesystem path.
        if (!/^[a-f0-9]{64}$/.test(old.hash) || !/^[a-z0-9]{1,10}$/.test(old.kind)) throw new Error('Invalid resource cache identity')
        const blob = join(blobs, old.hash + '.' + old.kind)
        if (bytesHash(readFileSync(blob)) !== old.hash) throw new Error('Feishu original snapshot digest mismatch')
        material = { ...old, blob }
      }
      if (!material) {
        const started = { at: new Date().toISOString(), state: 'unknown', reference, generation: configuration.generation, attemptNumber }
        writeFileSync(join(cache, identity + '-' + domainDigest(started) + '.started.json'), JSON.stringify(started), { flag: 'wx', mode: 0o600 })
        writeFileSync(receipt, JSON.stringify(started), { mode: 0o600 })
        const resource = await reader.resource(snapshot, reference, signal)
        totalBytes += resource.bytes.length
        if (totalBytes > 500_000_000) throw new Error('Feishu import total resource size limit')
        const suffix = extname(reference.name).slice(1).toLowerCase()
        const kind = mimeKinds[resource.mediaType] ?? (reference.type === 'file' && /^[a-z0-9]{1,10}$/.test(suffix) ? suffix : 'bin')
        const file = fixed(blobs, resource.bytes, kind)
        material = { ...file, kind, title: reference.name, importedAt, paths: [], parents: [], coverage: 'unreadable', regions: [],
          warnings: ['官方消息资源已取得，尚未解析或模型核读；转发中的同名文件不得自动合并为同一业务版本。'], links: [], images: [], attachments: [],
          remote: { version: 1, provider: 'feishu', ...anchor, resourceMessageId: reference.messageId, resourceKey: reference.key } }
        writeFileSync(receipt, JSON.stringify({ at: new Date().toISOString(), state: 'acquired', reference, material, generation: configuration.generation, attemptNumber, modelRead: false }), { mode: 0o600 })
      }
      const parent = { sourceId: source.id, locator }
      const existing = materials.find(item => item.id === material!.id)
      if (existing) { if (!existing.parents.some(item => item.locator === locator && item.sourceId === source.id)) existing.parents.push(parent) }
      else { material.parents = [parent]; materials.push(material) }
      downloaded.set(identity, material)
      if (reference.type === 'image') source.images.push({ hash: material.hash, locator })
      else source.attachments.push({ name: reference.name, locator, materialId: material.id })
      attempts.push({ reference, state: 'acquired', materialId: material.id, hash: material.hash, modelRead: false })
    } catch (error) {
      signal.throwIfAborted()
      const diagnostic = linkDiagnostic(error), previous = cached ?? null
      const failure = { at: new Date().toISOString(), state: 'failed', reference, diagnostic, generation: configuration.generation, attemptNumber, previous, modelRead: false }
      // Never overwrite previous attempt files: the per-resource file is only a
      // resume projection; each attempt receives a content-addressed history file.
      writeFileSync(join(cache, identity + '-' + domainDigest(failure) + '.attempt.json'), JSON.stringify(failure), { flag: 'wx', mode: 0o600 })
      writeFileSync(receipt, JSON.stringify(failure), { mode: 0o600 })
      attempts.push(failure); source.warnings.push('资源未取得：' + reference.name + '；' + diagnostic.category)
      if (reference.type === 'file') source.attachments.push({ name: reference.name, locator })
    }
  }
  source.regions = safeRegions(feishuMessageRegions(snapshot.messages))
  source.links = discoverLinks(source.regions).links
  const report = { version: 1, anchor, sourceId: source.id, sourceHash: source.hash, at: importedAt, messages: snapshot.messages.length,
    attempts, modelRead: false, warnings: source.warnings }
  const reportPath = join(cache, 'import-' + domainDigest(report) + '.json')
  writeFileSync(reportPath, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  return { materials, report, reportPath }
}
