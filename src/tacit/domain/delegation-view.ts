import { uiIcon, uiLogo } from './conversation-icons.ts'
import { safeText } from '../data-policy.ts'
import { observationProgress, observations } from './observations.ts'
/** Read-only projection and authenticated native forms; browsing never schedules work. */
import { randomUUID } from 'node:crypto'
import { escape as e } from '../page.ts'
import type { WorkCase } from '../model.ts'
import type { DomainRepository } from './repository.ts'
import { currentDelegation } from './delegation.ts'
const hidden = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${e(value)}">`
export function feishuConnectionEntry(caseId?: string, variant: 'button' | 'composer' = 'button') {
  const href = '/tacit/connections/feishu' + (caseId ? '?' + e(new URLSearchParams({ case: caseId })) : '')
  const style = variant === 'composer' ? 'dt-source-feishu' : 'button secondary'
  const label = variant === 'composer' ? uiIcon('feishu') + '连接飞书' : '连接飞书 →'
  return '<a class="' + style + '" data-tacit-feishu-connect href="' + href + '">' + label + '</a>'
}
export function feishuConnectionChip(id: string, observe = false) {
  return '<div class="dt-feishu-chip" data-tacit-feishu-chip>' + hidden('connection', id) + '<span>飞书会话 · 已验证收件</span><label><input type="checkbox" name="observe" value="true"' + (observe ? ' checked' : '') + '>持续接收这个会话的新消息</label><button type="button" data-tacit-feishu-remove aria-label="移除此委托的飞书来源">×</button></div>'
}
export function delegationForm(token: string, current?: WorkCase, draft?: { message: string; source: string; observe: boolean; sourceIssue?: string; connection?: string }): string {
  const sendLabel = current ? '发送并继续' : '委托 DeepTacit'
  const sourceIssue = draft?.sourceIssue
  return '<form method="post" action="/tacit/delegation/submit" class="wb-delegation-form dt-composer">' + hidden('token', token) + hidden('key', randomUUID()) +
    hidden('caseId', current?.id ?? '') + hidden('expectedRevision', current?.revision ?? 0) +
    '<label class="dt-message-label"><span class="dt-sr-only">' + (current ? '补充信息、纠正理解，或调整目标' : '你希望解决什么问题？') + '</span>' +
    '<textarea name="message" required maxlength="8000" rows="2" placeholder="和DeepTacit一起工作">' + e(safeText(draft?.message ?? '')) + '</textarea></label>' +
    (draft?.connection && /^[a-f0-9]{24}$/.test(draft.connection) ? feishuConnectionChip(draft.connection, draft.observe) : '') +
    '<div class="dt-composer-tools"><details data-tacit-composer-sources' + (sourceIssue ? ' open' : '') + '>' +
    '<summary>' + uiIcon('paperclip') + '<span>附上信息来源</span><span data-tacit-source-count hidden></span></summary>' +
    '<div class="dt-source-input"><div class="dt-source-heading"><label for="dt-composer-source">文件、文件夹或链接</label>' + feishuConnectionEntry(current?.id, 'composer') + '</div>' +
    '<textarea id="dt-composer-source" name="source" maxlength="4000" rows="2" aria-describedby="dt-source-help' + (sourceIssue ? ' dt-source-error' : '') + '"' +
    (sourceIssue ? ' aria-invalid="true"' : '') + ' placeholder="粘贴路径或链接，每行一条">' + e(safeText(draft?.source ?? '')) + '</textarea>' +
    '<span id="dt-source-help" class="dt-sr-only">来源随本条消息一起发送。</span>' +
    (sourceIssue ? '<p id="dt-source-error" class="dt-field-error">' + e(sourceIssue) + '</p>' : '') +
    '</div></details>' +
    '<button type="submit" class="dt-send" aria-label="' + sendLabel + '"><span class="dt-send-text">' + (current ? '发送' : sendLabel) + '</span>' + uiIcon('up') + '</button></div></form>'
}
export function delegationConversation(repository: DomainRepository, caseId: string, token: string, current: WorkCase, readOnly = false,
  capability?: (chatId: string) => { ready: boolean; reason: string }, receipts?: ReturnType<typeof import('./observations.ts').sourceSubscriptionStatus>): string {
  const messages = repository.revisions(caseId).filter(item => {
    if (item.kind !== 'delegation_message') return false
    const message = item.value as { action?: string; internal?: boolean }
    return message.action !== 'routing' && !message.internal
  }).slice(-30)
  return '<section id="delegation-conversation" class="dt-conversation" aria-label="对话"><h2>对话</h2><div class="wb-conversation conversation-scroll" role="log" aria-label="业务委托对话">' +
    (messages.map(item => {
      const message = item.value as { role: string; text: string }, user = message.role === 'user'
      const content = message.text.length > 900 ? '<p class="report-text">' + e(message.text.slice(0, 500)) + '…</p><details class="dt-message-more"><summary>阅读完整消息</summary><p class="report-text">' + e(message.text) + '</p></details>' : '<p class="report-text">' + e(message.text) + '</p>'
      return '<article class="wb-message ' + (user ? 'user message' : 'assistant message') + '">' + (user ? '<div class="dt-message-bubble">' : '<div class="dt-message-sender assistant-head">' + uiLogo + '<b>DeepTacit</b></div><div class="dt-message-content assistant-body">') + content + '</div><small class="message-time">' + (user ? '你 · ' : '') + e(new Date(item.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })) + '</small></article>'
    }).join('') || '<p class="dt-conversation-empty">说出目标，或在这里纠正已有理解。DeepTacit 会使用本事项授权材料推进，关键判断提交你审阅。</p>') + '</div>' +
    (readOnly ? '<p>只读模式，已有对话与成果保留。</p>' : '<div class="composer-area">' + delegationForm(token, current).replace('dt-composer"', 'dt-composer composer"') + '</div>') + '</section>'
}

export function delegationEnvironment(repository: DomainRepository, caseId: string, token: string, readOnly = false,
  capability?: (chatId: string) => { ready: boolean; reason: string }, receipts?: ReturnType<typeof import('./observations.ts').sourceSubscriptionStatus>, selectedChat?: string): string {
  const time = (value?: string) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '暂无'
  const sources = observations(repository, caseId).filter(item => !selectedChat || item.value.chatId === selectedChat).map(item => ({ ...item, progress: observationProgress(repository, caseId, item.revision.objectId),
    live: item.value.state === 'active' ? capability?.(item.value.chatId) : undefined }))
  if (selectedChat && !sources.length) return ''
  const content = '<section class="dt-source-controls" aria-label="委托与信息来源">' + (selectedChat ? '' : '<p>' + feishuConnectionEntry(caseId) + '</p>') +
    (sources.length ? '<section aria-label="持续信息源"><h3>持续信息源</h3>' + sources.map(({ revision, value, live, progress }) => {
      const receipt = receipts?.find(item => item.objectId === revision.objectId)
      const recent = progress.recentMeaningfulChange as { assessment?: { changeKind?: string; rationale?: string } } | undefined
      const coverage = progress.coverageState === 'complete' ? '官方读取范围已完整记录' : progress.coverageState === 'partial'
        ? '官方历史读取仅覆盖本次返回范围' : '此前时段覆盖未知，不能视为已同步完整'
      return '<article data-source-receipt data-source-observation="' + e(revision.objectId) + '"><b>飞书 · ' + e(value.identity) + '</b><p data-source-connection>' + e(receipt?.connection ?? (value.state === 'active' ? live?.ready ? '观察中' : '已授权观察 · 当前连接未就绪' : ({ pending: '等待接入验证', paused: '已暂停', disconnected: '已断开' })[value.state])) + '</p>' + (receipt ? '<p data-source-processing>' + e(receipt.processing) + '</p>' : '') +
        '<p class="meta" data-source-times>最近收到 ' + e(time(progress.lastReceivedAt)) + ' · 已分析至 ' + e(time(progress.lastClassifiedAt)) + ' · ' + progress.pendingCount + ' 条待分析</p>' +
        '<p class="meta">已入库 ' + progress.acquiredCount + ' 条消息修订 · AI 核读过 ' + progress.readCount + ' 份材料 · 关联修订 ' + progress.affectedRevisionCount + ' 项</p>' +
        (progress.recentReceipts.length ? '<details><summary>最近收件与原件</summary><ul>' + progress.recentReceipts.map(item =>
          '<li><p>' + e(item.summary) + '</p><p class="meta">收到 ' + e(time(item.receivedAt)) + ' · 消息 r' + item.version + ' · ' +
          e(item.savedAt ? '入库 ' + time(item.savedAt) : item.failure ?? (item.duplicate ? '与已收消息重复' : item.classified ? '已分类，未取得原件' : '待分析，尚未取得原件')) + '</p>' +
          item.originals.map(original => '<p><a href="/tacit/workbench?' + e(new URLSearchParams({ case: caseId, view: 'materials', sourceCategory: 'feishu', sourceChat: value.chatId, source: original.revisionId })) + '#material-preview">' +
            e(original.title) + ' →</a></p>').join('') +
          (item.priorVersions.length ? '<details><summary>查看较早修订</summary>' + item.priorVersions.map(version =>
            '<p><small>r' + version.version + ' · ' + e(time(version.receivedAt)) + '</small> ' + e(version.summary) + '</p>').join('') + '</details>' : '') +
          '</li>').join('') + '</ul></details>' : '') +
        (recent?.assessment?.rationale ? '<p><b>最近变化：</b>' + e(recent.assessment.rationale) + '</p>' : '') +
        '<p data-source-reason>' + e(live?.reason ?? (value.state === 'active' ? '尚未检查当前连接，请查看运行管理；保存的授权不代表正在接收新消息。' : value.reason)) + '</p><p class="meta">' + e(coverage) + '；已保存原件、分类依据和历史版本保留。</p>' +
        (!readOnly ? ['active', 'paused', 'disconnected'].filter(state => state !== value.state).map(state => '<form method="post" action="/tacit/observation/state">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('objectId', revision.objectId) + hidden('expectedRevision', revision.revision) + hidden('state', state) + '<button class="secondary">' + e(({ active: '继续观察', paused: '暂停观察', disconnected: '断开来源' })[state as 'active' | 'paused' | 'disconnected']) + '</button></form>').join('') : '') + '</article>'
    }).join('') + (!readOnly && receipts ? '<form method="post" action="/tacit/observation/reconnect">' + hidden('token', token) + hidden('caseId', caseId) + '<button class="secondary">重试连接</button><p class="meta">自动重连会持续尝试；此操作只检查原连接，不恢复已停止事项、不批准模型费用。</p></form><details><summary>代理不可用时修复连接</summary><form method="post" action="/tacit/observation/repair-direct">' + hidden('token', token) + hidden('caseId', caseId) + '<p>先验证当前应用可否直连飞书；验证成功后仅切换飞书连接路线，保留原网络配置，不恢复事项或改变费用授权。</p><button class="secondary">验证并使用飞书直连</button></form></details>' : '') + '</section>' : '') + '</section>'
  return content
}

export function delegationSettings(repository: DomainRepository, caseId: string, token: string, readOnly: boolean) {
  const delegation = currentDelegation(repository, caseId)
  return delegation ? '<details><summary>委托与信息来源 · ' + (delegation.value.state === 'paused' ? '已暂停新工作' : '自主推进') + '</summary><p>' + e(delegation.value.objective) + '</p>' +
      '<ul>' + delegation.value.sourceInputs.map(source => '<li>' + e(source) + '</li>').join('') + '</ul><p>明确提供来源不等于已成功取得或核读；实际覆盖见材料。普通材料不能扩大权限。</p>' +
      (!readOnly ? '<form method="post" action="/tacit/delegation/state">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('expectedRevision', delegation.revision.revision) + hidden('state', delegation.value.state === 'paused' ? 'active' : 'paused') + '<button class="secondary">' + (delegation.value.state === 'paused' ? '继续委托' : '暂停新工作') + '</button></form><p class="muted">暂停保留在途请求、原件与历史；继续不会自动重试未知费用调用。</p>' : '') + '</details>' : ''
}
