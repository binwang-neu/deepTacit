/** Shared script-free status presentation. All strings are escaped; no material/model HTML is accepted. */
import type { WorkbenchActivity } from './domain/workbench-activity.ts'
import { platformLink, WORKBENCH } from './platform-navigation.ts'
export interface WorkbenchStatus {
  caseId: string; title: string; description: string; tone: string; configured: boolean
  revalidationCount: number; needsRevalidation: boolean; activities: WorkbenchActivity[]
  caseControl?: { phase: 'active' | 'stopping' | 'stopped'; revision: number; digest: string; pendingUnknown: number; canControl: boolean; canStop?: boolean }
  callHistory?: { unknownCount: number; authorizedUnknownCount: number; terminalCount: number; coordinatorSessionId?: string
    recoveryTasks?: { sessionId: string; title: string }[] }
  hasSkills?: boolean
  canContinue?: boolean
  lastActivityAt?: string
}
const escape = (value: unknown) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const states = { running: '进行中', pending: '已排队', waiting: '等待处理', completed: '已完成', failed: '执行失败', stopped: '已停止', ended: '已结束' }
const formatTime = (at: string | number) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(at))
const elapsed = (at: string, now: number) => { const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000)); return seconds < 60 ? seconds + ' 秒' : seconds < 3600 ? Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒' : Math.floor(seconds / 3600) + ' 小时 ' + Math.floor(seconds % 3600 / 60) + ' 分' }
function renderVerificationProgress(item: WorkbenchActivity): string {
  const p = item.verificationProgress
  if (!p) return ''
  const [label, count] = p.procedure.total ? ['规程核验', p.procedure] as const : ['规则核验', p.rules] as const
  const note = p.submitted ? '完整核验已提交；不代表晋级或发布通过。'
    : ['failed', 'stopped', 'ended'].includes(item.state) ? '任务已中断或停止，已保存进度保留；尚未最终提交。'
      : '已保存检查点，尚未最终提交。'
  return '<div class="dt-verification-progress" data-tacit-verification-progress="' + escape(item.ticketId ?? item.sessionId ?? '') + '">' +
    '<div class="dt-verification-heading"><span>' + escape(item.title) + ' · ' + label + '</span><strong>' + count.saved + '/' + count.total + '</strong></div>' +
    (count.total ? '<progress max="' + count.total + '" value="' + count.saved + '" aria-label="' + label + '已保存" aria-valuetext="' + count.saved + '/' + count.total + ' 项已保存"></progress>' : '') +
    '<p>规则 ' + p.rules.saved + '/' + p.rules.total + (p.gaps.total ? ' · 缺口 ' + p.gaps.saved + '/' + p.gaps.total : '') + '</p>' +
    '<p class="dt-verification-note">' + note + '</p></div>'
}
function recoveryLink(status: WorkbenchStatus, compact = false): string {
  if (status.caseControl && status.caseControl.phase !== 'active') return ''
  if (!status.callHistory || status.callHistory.unknownCount <= status.callHistory.authorizedUnknownCount) return ''
  const pending = status.callHistory.recoveryTasks
  if (pending && !pending.length) return '' // Closed historical calls are not recoverable tasks.
  const href = escape(WORKBENCH + '?' + new URLSearchParams({ case: status.caseId, view: 'progress' }) + '#model-recovery')
  const mainOnly = pending?.length === 1 && pending[0]!.sessionId === status.callHistory.coordinatorSessionId
  if (compact && status.tone === 'running') return '<p class="dt-work-meta">' + (mainOnly ? '主 Agent 尚待恢复；当前任务继续进行。' : '另有工作等待恢复；当前任务继续进行。')
    + '<a data-tacit-drawer="待恢复工作" href="' + href + '">查看待恢复工作 →</a></p>'
  const label = mainOnly ? '恢复主 Agent' : pending?.length === 1 ? '恢复：' + pending[0]!.title : '恢复任务'
  return '<p class="wb-actions"><a class="button" data-tacit-drawer="恢复任务" href="' + href + '">' + escape(label) + ' →</a></p>'
}
/** Opens a current server-validated form. Read-only status polling never resumes execution. */
function continuationLink(status: WorkbenchStatus): string {
  if (!status.canContinue) return ''
  return '<p class="wb-actions"><a class="button" data-tacit-drawer="修复与续跑" href="' + escape(WORKBENCH + '?' + new URLSearchParams({ case: status.caseId, view: 'progress' }) + '#delegation-continuation') + '">检查原因并继续 →</a></p>'
}
export function renderWorkbenchStatus(status: WorkbenchStatus, now = Date.now()): string {
  const e = escape, url = WORKBENCH + '?' + new URLSearchParams({ case: status.caseId, view: 'results' }) + '#change-impact'
  const history = status.callHistory, diagnostics = WORKBENCH + '?' + new URLSearchParams({ case: status.caseId, view: 'progress' }) + '#model-call-history'
  return '<section class="wb-status ' + e(status.tone) + '" aria-label="当前处理状态" data-tacit-live-status><strong class="wb-status-title">' +
    (status.tone === 'running' ? '<span class="wb-status-spinner" aria-hidden="true"></span>' : '') + e(status.title) + '</strong><p>' + e(status.description) + '</p>' +
    (status.activities.length ? '<ul class="wb-activities" aria-label="任务活动">' + status.activities.map(item => {
      const link = item.sessionId ? '<a data-tacit-session="' + e(item.sessionId) + '" target="_top" href="' + e(platformLink(WORKBENCH + '?case=' + encodeURIComponent(status.caseId)) + '&tacitSession=' + encodeURIComponent(item.sessionId)) + '">查看会话详情 →</a>' : ''
      return '<li data-tacit-task="' + e(item.ticketId ?? 'coordinator') + '"><div class="wb-activity-heading"><b>' + e(item.title) + '</b><span class="meta">' + e(item.role) + ' · ' + states[item.state] + '</span></div>' +
        '<p>当前步骤：' + e(item.step) + (item.round ? '<span class="meta"> · ' + e(item.round) + '</span>' : '') + '</p>' +
        (item.lastAction ? '<p class="meta">' + e(item.lastAction) + '</p>' : '') +
        renderVerificationProgress(item) +
        (item.progress ? '<p class="wb-activity-progress"><b>执行者最新汇报：</b>' + e(item.progress.slice(0, 260)) + (item.progress.length > 260 ? '…</p><details><summary>展开本次汇报</summary><p>' + e(item.progress) + '</p></details>' : '</p>') + '<p class="meta">此汇报说明执行进展，重要判断以成果中的依据及独立核验为准。</p>' : '') +
        '<p class="meta">最近活动：' + (item.at ? '<time datetime="' + e(item.at) + '">' + e(formatTime(item.at)) + '</time>' : '尚无执行记录') +
        (item.since ? ' · 本次请求已等待 ' + e(elapsed(item.since, now)) : '') + '</p>' +
        (item.state === 'running' && item.at && now - Date.parse(item.at) >= 120_000 ? '<p class="meta">最近没有新活动记录；模型响应或工具处理可能较慢。可查看会话详情，此提示不代表任务失败。</p>' : '') +
        (link ? '<p class="meta">' + link + '</p>' : '') + '</li>'
    }).join('') + '</ul>' : '') +
    (history && (history.unknownCount || history.terminalCount) ? '<aside class="wb-call-history" aria-label="历史模型调用"><strong>历史调用记录</strong><p>' +
      (history.unknownCount ? e(history.unknownCount) + ' 笔调用的结果或费用尚待核对。' + (history.authorizedUnknownCount ? '其中 ' + e(history.authorizedUnknownCount) + ' 笔已有继续授权，原未知记录保留。' : '') : '') +
      (history.terminalCount ? e(history.terminalCount) + ' 笔调用曾返回未完成或失败。' : '') +
      '这些记录不会撤销已完成任务或已保存成果。</p>' +
      (history.coordinatorSessionId ? '<p>主 Agent 等待恢复：后续任务派发前需核对其未知调用并明确授权继续；不影响已完成任务的结果。' +
        '<a data-tacit-session="' + e(history.coordinatorSessionId) + '" target="_top" href="' + e(platformLink(WORKBENCH + '?case=' + encodeURIComponent(status.caseId)) + '&tacitSession=' + encodeURIComponent(history.coordinatorSessionId)) + '">查看主 Agent 会话 →</a></p>' : '') +
      '<a href="' + e(diagnostics) + '">核对调用记录与费用 →</a></aside>' : '') +
    (status.hasSkills ? '<p class="wb-skill-assurance">Skill 核验与发布单独记录，任务完成不代表验收通过。<a href="' + e(WORKBENCH + '?' + new URLSearchParams({ case: status.caseId, view: 'advanced' }) + '#business-skills') + '">查看 Skill 核验与发布状态 →</a></p>' : '') +
    (status.needsRevalidation ? '<div class="wb-actions"><a class="button secondary" href="' + e(url) + '">查看受影响结果并复核' + (status.revalidationCount ? ' · ' + status.revalidationCount + ' 项' : '') + ' →</a></div>' : '') +
    (!status.configured ? '<p>模型服务尚未配置。可以先保存事项和准备材料；AI 处理需管理员在运行管理中配置模型引用。</p>' : '') +
    recoveryLink(status) + continuationLink(status) + '<p class="meta wb-status-check">状态检查：' + e(formatTime(now)) + '（北京时间） · 每 10 秒只读检查，不会调用 AI</p></section>'
}
/** Validate the small same-origin status contract before using it in the embedded document. */
export function isWorkbenchStatus(value: unknown): value is WorkbenchStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as WorkbenchStatus, text = (s: unknown, max = 1000) => typeof s === 'string' && s.length <= max
  const time = (s: unknown) => s === undefined || text(s, 40) && Number.isFinite(Date.parse(s as string))
  const count = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0
  const h = v.callHistory, control = v.caseControl
  return text(v.caseId, 200) && !!v.caseId && text(v.title) && text(v.description, 4000) && ['running', 'warning', 'waiting', 'paused', 'ready'].includes(v.tone)
    && (control === undefined || !!control && ['active', 'stopping', 'stopped'].includes(control.phase) && count(control.revision) && /^[a-f0-9]{64}$/.test(control.digest) && count(control.pendingUnknown) && typeof control.canControl === 'boolean' && (control.canStop === undefined || typeof control.canStop === 'boolean'))
    && typeof v.configured === 'boolean' && typeof v.needsRevalidation === 'boolean' && Number.isSafeInteger(v.revalidationCount) && v.revalidationCount >= 0
    && (v.hasSkills === undefined || typeof v.hasSkills === 'boolean')
    && (v.canContinue === undefined || typeof v.canContinue === 'boolean')
    && time(v.lastActivityAt)
    && (h === undefined || !!h && typeof h === 'object' && !Array.isArray(h) && count(h.unknownCount) && count(h.authorizedUnknownCount)
      && h.authorizedUnknownCount <= h.unknownCount && count(h.terminalCount) && (h.coordinatorSessionId === undefined || text(h.coordinatorSessionId, 200) && !!h.coordinatorSessionId)
      && (h.recoveryTasks === undefined || Array.isArray(h.recoveryTasks) && h.recoveryTasks.length <= 64
        && h.recoveryTasks.every(task => task && text(task.sessionId, 200) && !!task.sessionId && text(task.title, 200) && !!task.title)))
    && Array.isArray(v.activities) && v.activities.length <= 64 && v.activities.every(item => item && typeof item === 'object'
      && text(item.title) && text(item.role, 100) && Object.hasOwn(states, item.state) && text(item.step, 10000)
      && (item.ticketId === undefined || text(item.ticketId, 200)) && (item.sessionId === undefined || text(item.sessionId, 200))
      && time(item.at) && time(item.since) && (item.round === undefined || text(item.round, 200)) && (item.lastAction === undefined || text(item.lastAction, 1000))
      && (item.progress === undefined || text(item.progress, 2000))
      && (item.currentGoal === undefined || typeof item.currentGoal === 'boolean')
      && (item.verificationProgress === undefined || !!item.verificationProgress && typeof item.verificationProgress === 'object'
        && [item.verificationProgress.rules, item.verificationProgress.gaps, item.verificationProgress.procedure].every(part => part
          && count(part.saved) && count(part.total) && part.saved <= part.total && part.total <= 20000)
        && typeof item.verificationProgress.submitted === 'boolean' && time(item.verificationProgress.savedAt)))
}

/** Static control artwork shared by initial rendering and live command responses. */
export function caseControlLabel(phase: 'active' | 'stopping' | 'stopped'): string {
  return phase === 'active' ? '停止' : phase === 'stopping' ? '正在停止' : '继续事项'
}
export function renderCaseControlContent(phase: 'active' | 'stopping' | 'stopped'): string {
  return phase === 'active' ? '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="1.4" /></svg>'
    : phase === 'stopping' ? '<span class="dt-case-control-spinner" aria-hidden="true"></span><span class="dt-sr-only">正在停止</span>' : '继续事项'
}
/** The container stays still; only an executing state owns a spinner. */
export function renderCurrentWorkIcon(status: Pick<WorkbenchStatus, 'tone' | 'caseControl'>): string {
  if (status.caseControl?.phase === 'stopping' || status.tone === 'running' && status.caseControl?.phase !== 'stopped') return '<span class="dt-work-spinner"></span>'
  const path = status.caseControl?.phase === 'stopped' ? '<rect x="5" y="5" width="14" height="14" rx="2"/>'
    : status.tone === 'warning' ? '<path d="m12 3 10 18H2ZM12 9v5"/><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none"/>'
      : status.tone === 'ready' ? '<path d="m5 12 4 4L19 6"/>' : '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'
  return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">' + path + '</svg>'
}
/** Compact overview; the full diagnostic projection remains available on demand. */
export function renderCurrentWorkStatus(status: WorkbenchStatus, now = Date.now()): string {
  const current = status.activities.filter(item => item.currentGoal !== false)
  const active = current.find(item => item.state === 'running')
  const latest = status.lastActivityAt ?? current.flatMap(item => item.at ? [item.at] : []).sort().at(-1)
  const url = WORKBENCH + '?' + new URLSearchParams({ case: status.caseId, view: 'progress' })
  const description = (status.tone === 'running' && active ? active.step : status.description)
    + (status.tone === 'running' && active?.since ? ' · 本次请求已等待 ' + elapsed(active.since, now) : '')
  const verification = active ? active.verificationProgress ? active : undefined : current.find(item => item.verificationProgress)
  const p = verification?.verificationProgress
  const count = p && (p.procedure.total ? p.procedure : p.rules)
  const label = p?.procedure.total ? '规程核验' : '规则核验'
  const pending = status.callHistory?.recoveryTasks
  const recoverable = (!status.caseControl || status.caseControl.phase === 'active') && !!status.callHistory && status.callHistory.unknownCount > status.callHistory.authorizedUnknownCount && (!pending || !!pending.length)
  const recoveryNote = recoverable && status.tone === 'running' ? '<a class="dt-work-recovery-note" data-tacit-drawer="待恢复工作" href="' + escape(url + '#model-recovery') + '" title="' + (pending?.length === 1 && pending[0]!.sessionId === status.callHistory?.coordinatorSessionId ? '主 Agent 尚待恢复；当前任务继续进行' : '另有工作等待恢复；当前任务继续进行') + '">另有待恢复</a>' : ''
  const title = status.tone === 'running' && active ? active.title : status.title
  const c = status.caseControl
  const control = c ? '<button type="button" class="dt-case-control" title="' + caseControlLabel(c.phase) + '" aria-label="' + caseControlLabel(c.phase) + '" data-tacit-case-action="' + (c.phase === 'stopped' ? 'resume' : 'stop') + '" data-case-id="' + escape(status.caseId) + '" data-control-digest="' + escape(c.digest) + '" data-control-revision="' + c.revision + '" data-control-phase="' + c.phase + '" data-unknown-count="' + c.pendingUnknown + '"' + (!c.canControl || c.phase === 'stopping' || c.phase === 'active' && c.canStop === false ? ' disabled' : '') + '>' + renderCaseControlContent(c.phase) + '</button>' : ''
  return '<section class="dt-work-card dt-work-strip ' + escape(status.tone) + '" aria-label="当前处理状态" data-tacit-live-status data-tacit-compact-status>' +
    '<div class="dt-work-strip-heading"><div class="dt-work-heading"><span class="dt-work-dot" aria-hidden="true">' + renderCurrentWorkIcon(status) + '</span><h2>当前工作</h2><strong title="' + escape(title) + '">' + escape(title) + '</strong></div>' +
    '<div class="dt-work-strip-nav">' + recoveryNote + '<a class="dt-work-detail" data-tacit-drawer="当前工作" href="' + escape(url) + '" title="查看工作记录' + (latest ? ' · 最近活动：' + escape(formatTime(latest)) : '') + '">详情 ↗</a>' + control + '</div></div>' +
    '<p class="dt-work-description" title="' + escape(description) + '">' + escape(description) + '</p>' +
    (p && count ? '<div class="dt-work-progress-inline" data-tacit-verification-progress="' + escape(verification!.ticketId ?? verification!.sessionId ?? '') + '">' +
      '<span>' + label + ' <b>' + count.saved + '/' + count.total + '</b></span>' +
      (count.total ? '<progress max="' + count.total + '" value="' + count.saved + '" aria-label="' + label + '已保存" aria-valuetext="' + count.saved + '/' + count.total + ' 项已保存"></progress>' : '') +
      '<span class="dt-work-progress-state" title="规则 ' + p.rules.saved + '/' + p.rules.total + ' · 缺口 ' + p.gaps.saved + '/' + p.gaps.total + '">' + (p.submitted ? '完整核验已提交' : ['failed', 'stopped', 'ended'].includes(verification!.state) ? '进度保留 · 尚未最终提交' : '已保存 · 尚未最终提交') + '</span></div>' : '') +
    (status.canContinue || recoverable && status.tone !== 'running' ? '<div class="dt-work-strip-actions">' +
      (recoverable && status.tone !== 'running' ? recoveryLink(status) : '') + continuationLink(status) + '</div>' : '') +
    '</section>'
}
