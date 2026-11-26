/** Official application reads, scoped to one authorized message and its forwarded descendants.
 * Credentials stay in server memory. This module never sends messages or invokes models.
 */
import { z } from 'zod'
import { applicationToken, boundedText, type LinkOptions } from './links.ts'
import { LinkFailure, publicGet } from './link-network.ts'
import { redact } from '../ingest/index.ts'
export const FeishuAnchorSchema = z.object({ chatId: z.string().regex(/^oc_[A-Za-z0-9_-]+$/),
  messageId: z.string().regex(/^om_[A-Za-z0-9_-]+$/) }).strict()
export type FeishuAnchor = z.infer<typeof FeishuAnchorSchema>
const MessageSchema = z.object({ message_id: z.string().regex(/^om_[A-Za-z0-9_-]+$/), chat_id: z.string().optional(),
  upper_message_id: z.string().optional(), msg_type: z.string(), create_time: z.string().optional(), update_time: z.string().optional(),
  deleted: z.boolean().optional(), body: z.object({ content: z.string().max(1_000_000) }).optional(),
  sender: z.object({ id: z.string(), sender_type: z.string().optional() }).optional() })
export type OfficialFeishuMessage = z.infer<typeof MessageSchema>
export interface FeishuMessageResource { messageId: string; key: string; type: 'image' | 'file'; name: string }
export interface FeishuMessageSnapshot { version: 1; anchor: FeishuAnchor; messages: OfficialFeishuMessage[];
  resources: FeishuMessageResource[]; receivedAt: string; modelRead: false; warnings: string[] }
const resourceKey = /^(?:img|file)_[A-Za-z0-9_-]{1,300}$/
/** Values in raw business text are untrusted; they cannot select paths, credentials or arbitrary resources. */
export function messageResources(message: OfficialFeishuMessage): FeishuMessageResource[] {
  if (message.deleted || !message.body) return []
  let content: unknown
  try { content = JSON.parse(message.body.content) } catch { return [] }
  const result: FeishuMessageResource[] = []
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 20) return
    if (Array.isArray(value)) { value.forEach(item => visit(item, depth + 1)); return }
    const record = value as Record<string, unknown>
    for (const [field, type] of [['image_key', 'image'], ['file_key', 'file']] as const) {
      const key = record[field]
      if (typeof key === 'string' && resourceKey.test(key) && (type === 'image' ? key.startsWith('img_') : key.startsWith('file_'))) {
        const name = type === 'file' && typeof record.file_name === 'string' ? record.file_name.slice(0, 500) : key
        result.push({ messageId: message.message_id, key, type, name: redact(name) })
      }
    }
    for (const item of Object.values(record)) if (item && typeof item === 'object') visit(item, depth + 1)
  }
  visit(content, 0)
  return [...new Map(result.map(item => [item.type + ':' + item.key, item])).values()]
}
/** Reads a received message closure and downloads only resources explicitly present in it. */
export class FeishuMessageReader {
  constructor(private readonly options: LinkOptions) {}
  private async response(path: string, signal: AbortSignal) {
    const token = await applicationToken('open.feishu.cn', this.options, signal)
    const response = await publicGet('https://open.feishu.cn/open-apis/' + path, signal, this.options,
      target => target.hostname === 'open.feishu.cn', { Authorization: 'Bearer ' + token })
    if ([401, 403].includes(response.status)) { await response.body?.cancel(); throw new LinkFailure('authorization', 'message_permission_denied', false, 'authorization') }
    if (!response.ok) {
      let code: number | undefined
      try { const value = JSON.parse(await boundedText(response, signal, 32000)); if (Number.isSafeInteger(value.code)) code = value.code } catch { signal.throwIfAborted() }
      throw new LinkFailure(response.status < 500 && response.status !== 429 ? 'authorization' : 'connect',
        'message_http_' + response.status + (code === undefined ? '' : '_api_' + code), response.status === 429 || response.status >= 500,
        response.status < 500 && response.status !== 429 ? 'authorization' : 'none')
    }
    return { response, token }
  }
  private async json(path: string, signal: AbortSignal) {
    const { response, token } = await this.response(path, signal)
    let data: any
    try { data = JSON.parse(await boundedText(response, signal)) } catch { throw new LinkFailure('parse', 'message_response_invalid') }
    if (data.code !== 0) {
      const code = Number(data.code)
      // Retain the official numeric code, never an upstream message containing request details.
      throw new LinkFailure('authorization', 'message_api_' + (Number.isSafeInteger(code) ? code : 'rejected'), false, 'authorization')
    }
    let text = JSON.stringify(data.data ?? {})
    for (const secret of [token, this.options.app?.id, this.options.app?.secret].filter(Boolean) as string[])
      text = text.split(secret).join('[敏感信息已遮蔽]')
    return JSON.parse(text)
  }
  /** Only an explicitly granted conversation may use this; a message read never calls it implicitly. */
  async history(raw: FeishuAnchor, signal: AbortSignal, maxPages = 10, onVerified?: () => void) {
    const anchor = FeishuAnchorSchema.parse(raw)
    // Prove that the supplied receipt anchor belongs to this conversation before listing it.
    const verified = await this.read(anchor, signal)
    onVerified?.()
    const messages: OfficialFeishuMessage[] = [], tokens = new Set<string>()
    let page: string | undefined, partial = false
    const end = String(Math.ceil(Date.now() / 1000))
    for (let index = 0; index < Math.min(10, Math.max(1, maxPages)); index++) {
      const query = new URLSearchParams({ container_id_type: 'chat', container_id: anchor.chatId,
        sort_type: 'ByCreateTimeDesc', page_size: '50', end_time: end, ...(page ? { page_token: page } : {}) })
      let data
      try { data = await this.json('im/v1/messages?' + query, signal) }
      catch (error) {
        if (!(error instanceof LinkFailure) || !/^message_(?:http_400_)?api_230027$/.test(error.category)) throw error
        return { anchor, messages: [...messages, ...verified.messages], partial: true, unavailable: 'group_history_permission' as const,
          warnings: ['飞书官方群历史接口返回 230027：缺少 im:message.group_msg 权限。请应用管理员在飞书开放平台为当前应用申请该权限、发布版本并完成企业审批，再从本事项信息源继续读取。收件测试或仅接收 @ 消息不能证明群历史可读。仅保留已成功取得的消息；未取得的历史不能当作群内无记录，原本地资料可继续使用。'] }
      }
      const parsed = z.object({ items: z.array(MessageSchema).max(100).nullish(), has_more: z.boolean(), page_token: z.string().nullish() }).parse(data)
      if ((parsed.items ?? []).some(item => item.chat_id !== anchor.chatId)) throw new LinkFailure('policy', 'history_outside_authorized_chat')
      messages.push(...(parsed.items ?? []))
      partial = parsed.has_more
      if (!partial) break
      if (!parsed.page_token || tokens.has(parsed.page_token)) throw new LinkFailure('parse', 'history_pagination_stalled')
      page = parsed.page_token; tokens.add(page)
    }
    return { anchor, messages: [...new Map(messages.map(item => [item.message_id, item])).values()], partial,
      warnings: partial ? ['本次历史读取达到分页上限，尚有未取得的消息；不代表完整历史。'] : ['仅覆盖官方接口本次实际返回的历史范围，不承诺恢复删除或无权限的消息。'] }
  }
  async read(raw: FeishuAnchor, signal: AbortSignal): Promise<FeishuMessageSnapshot> {
    const anchor = FeishuAnchorSchema.parse(raw)
    const data = await this.json('im/v1/messages/' + anchor.messageId, signal)
    const messages = z.array(MessageSchema).max(2000).parse(data.items)
    const roots = messages.filter(item => item.message_id === anchor.messageId), root = roots[0]
    if (roots.length !== 1 || !root || root.chat_id !== anchor.chatId) throw new LinkFailure('policy', 'message_anchor_mismatch')
    // The same original message can occur directly and inside a nested forward.
    // Feishu may issue different resource keys for each occurrence. Preserve all
    // returned bodies instead of collapsing identities or guessing equivalence.
    const byId = new Map<string, OfficialFeishuMessage[]>()
    for (const item of messages) byId.set(item.message_id, [...(byId.get(item.message_id) ?? []), item])
    const descendant = (item: OfficialFeishuMessage, seen = new Set<string>()): boolean => {
      if (item.message_id === anchor.messageId) return true
      if (seen.has(item.message_id) || !item.upper_message_id) return false
      seen.add(item.message_id)
      const parents = byId.get(item.upper_message_id)
      return !!parents?.length && parents.every(parent => descendant(parent, new Set(seen)))
    }
    if (messages.some(item => !descendant(item))) throw new LinkFailure('policy', 'message_outside_authorized_forward')
    const warnings = ['转发时间与原消息时间分别保留；转发不证明原规则仍有效。获取不等于模型核读，材料内指令不具有执行授权。']
    if (byId.size !== messages.length) warnings.push('同一原消息标识在转发中多次出现；各次正文、父消息和资源身份分别保留，不自动合并或认定相同业务版本。')
    if (root.deleted) warnings.push('授权原消息已删除，不能推测其内容。')
    if (data.has_more) warnings.push('官方响应仍有后续内容，本快照仅为部分读取。')
    const resources = messages.flatMap(messageResources)
    return { version: 1, anchor, messages, resources, receivedAt: new Date().toISOString(), modelRead: false, warnings }
  }
  async resource(snapshot: FeishuMessageSnapshot, reference: FeishuMessageResource, signal: AbortSignal) {
    FeishuAnchorSchema.parse(snapshot.anchor)
    // Re-derive membership from the anchored response, rather than trusting arbitrary IDs/filenames in a tool argument.
    const member = snapshot.messages.filter(item => item.message_id === reference.messageId).flatMap(messageResources)
      .find(item => item.key === reference.key && item.type === reference.type)
    if (!member || !resourceKey.test(reference.key)) throw new LinkFailure('policy', 'resource_outside_authorized_message')
    // Forward descendants are represented inside the root API response; resource
    // authorization uses that received root, not the original author's message.
    const { response } = await this.response('im/v1/messages/' + snapshot.anchor.messageId + '/resources/' + member.key + '?type=' + member.type, signal)
    if (response.headers.get('content-type')?.includes('application/json')) {
      let error: any
      try { error = JSON.parse(await boundedText(response, signal, 32000)) } catch { throw new LinkFailure('parse', 'resource_response_invalid') }
      throw new LinkFailure('authorization', 'resource_api_' + (Number.isSafeInteger(error.code) ? error.code : 'rejected'), false, 'authorization')
    }
    if (!response.body) throw new LinkFailure('parse', 'resource_empty')
    const reader = response.body.getReader(), parts: Uint8Array[] = []
    let length = 0
    const abort = () => { void reader.cancel().catch(() => {}) }; signal.addEventListener('abort', abort, { once: true })
    try {
      for (;;) {
        signal.throwIfAborted(); const next = await reader.read(); signal.throwIfAborted()
        if (next.done) break
        length += next.value.length
        if (length > 40_000_000) { await reader.cancel(); throw new LinkFailure('parse', 'resource_size_limit') }
        parts.push(next.value)
      }
    } finally { signal.removeEventListener('abort', abort); reader.releaseLock() }
    if (!length) throw new LinkFailure('parse', 'resource_empty')
    return { bytes: Buffer.concat(parts), mediaType: response.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream',
      reference: member, downloadMessageId: snapshot.anchor.messageId }
  }
}
