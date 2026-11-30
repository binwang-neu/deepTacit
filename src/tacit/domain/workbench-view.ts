import type { skillTaskRepairs, blockedTaskContinuations } from './skill-recovery.ts'
import { uiIcon, uiLogo } from './conversation-icons.ts'
import { delegationForm } from './delegation-view.ts'
import { providerReadinessText, type ProviderReadiness } from './provider-readiness.ts'
/** Task-oriented presentation only. Every write remains an existing authenticated native form. */
import { randomUUID } from 'node:crypto'
import { escape as e } from '../page.ts'
import { workbenchDocument } from '../workbench-style.ts'
import { WORKBENCH } from '../platform-navigation.ts'
import type { WorkCase } from '../model.ts'
import type { caseNameHistory } from './case-naming.ts'
import type { WorkbenchActivity } from './workbench-activity.ts'
import { renderCurrentWorkStatus, renderWorkbenchStatus, type WorkbenchStatus } from '../workbench-status.ts'
export const WORKBENCH_VIEWS = ['overview', 'materials', 'progress', 'results', 'questions', 'work', 'skills', 'advanced'] as const
export type WorkbenchView = typeof WORKBENCH_VIEWS[number]
export interface WorkbenchState {
  caseControl?: import('./case-control.ts').CaseControlStatus
  delegation?: { state: 'active' | 'paused' | 'completed'; hasReply: boolean; delivery?: { requestedSkill: boolean; pending: boolean; stage: string; needsEvidenceCount?: number } }
  activities?: WorkbenchActivity[]
  providerReadiness?: ProviderReadiness
  modelIssue?: { status: 'incomplete' | 'failed'; reason: string; billingKnown: boolean }
  revision: string; contentRevision?: string; paused: boolean; readOnly: boolean; configured: boolean; materials: number; activeCalls: number;
  pendingReviewHandoffs?: number
  reviewDispatchIssue?: string
  tasks: number; runningTasks?: number; failed: boolean; unresolvedUnknown: boolean; results: number; questions: number; published: number;
  needsRevalidation: boolean; revalidationCount?: number; revalidationInProgress?: number; revalidationVerifying?: number; revalidationWaiting?: number; budgetMode?: string
  revalidationBlockedReason?: string
  recentCompletedCount?: number; completedAfterInterruption?: number; callHistory?: WorkbenchStatus['callHistory']; hasSkills?: boolean
  skillRepairs?: ReturnType<typeof skillTaskRepairs>
  taskContinuations?: ReturnType<typeof blockedTaskContinuations>
  routingBlocker?: { code: string; reason: string }
  caseScopeRepairCount?: number
  lastActivityAt?: string
  lastResultAt?: string
}
export const viewUrl = (caseId: string, view: WorkbenchView, extra: Record<string, string> = {}) => WORKBENCH + '?' + new URLSearchParams({ case: caseId, view, ...extra })
export const workbenchDrawerParent = (href: string, label: string) => '<a class="button secondary wb-drawer-parent" data-tacit-drawer-parent="' + e(label) + '" href="' + e(href) + '">‹ ' + e(label) + '</a>'
const hidden = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${e(value)}">`
export function caseForm(token: string, current?: WorkCase): string {
  return '<form method="post" action="/tacit/cases/save">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('action', 'save') +
    hidden('caseId', current?.id ?? '') + hidden('expectedRevision', current?.revision ?? 0) + hidden('note', '保存调查问题与范围') + (current?.titleRevision ? hidden('expectedTitleRevision', current.titleRevision) : '') +
    '<label>事项名称<input name="title" required maxlength="160" placeholder="例如：集成电路生产" value="' + e(current?.title ?? '') + '"></label>' +
    '<label>你希望得到什么答案？<textarea name="objective" required maxlength="3000" rows="3" placeholder="例如：平台新建项目、起草生产计划，通常由哪个岗位负责？">' + e(current?.objective ?? '') + '</textarea></label>' +
    '<details><summary>调查范围与排除项' + (current ? '' : '（已填入安全默认值，可修改）') + '</summary><label>这次只看什么？<textarea name="scope" required maxlength="3000" rows="3">' + e(current?.scope ?? '仅本次提交的材料；不访问未授权资料，不将未提供的事实当作结论。') + '</textarea></label></details>' +
    '<p class="muted">这里只保存问题，不会调用 AI，也不会恢复已暂停的处理。</p><button type="submit">' + (current ? '保存事项信息' : '创建事项，下一步添加材料') + '</button></form>'
}
export function statusText(state: WorkbenchState): Pick<WorkbenchStatus, 'title' | 'description' | 'tone' | 'reviewDispatchAction'> {
  if (state.readOnly) return { title: '只读恢复模式', description: '可以查看已有结果与材料，不能提交新操作。请联系管理员检查恢复状态。', tone: 'warning' }
  if (state.caseControl?.phase === 'stopping') return { title: '正在停止', description: '正在结束本事项的协调、模型请求与工具执行，原件、成果及检查点保留。', tone: 'paused' }
  if (state.caseControl?.phase === 'stopped') return { title: '已停止', description: '本事项已停止，新消息不会触发执行。点击“继续事项”从已有进度恢复。', tone: 'paused' }
  const executing = state.activities?.find(item => item.state === 'running' && item.currentGoal !== false)
  if (state.activeCalls && state.delegation && executing) return { title: executing.title, description: executing.step, tone: 'running' }
  if (state.activeCalls) return { title: 'AI 正在处理', description: state.paused ? '已暂停新的任务，但仍有在途请求。请等待它结算，不要重复提交。' : '任务已提交，正在读取或核验材料。完成后此页会提示更新，不需要重新提交目录。', tone: 'running' }
  if (state.runningTasks && executing) return { title: executing.title, description: executing.step, tone: 'running' }
  if (state.modelIssue) return { title: state.modelIssue.status === 'incomplete' ? '模型输出未完成' : '模型返回执行失败',
    description: (state.modelIssue.reason === 'max_output_tokens' ? '提供商报告达到输出限制。' : state.modelIssue.reason === 'content_filter' ? '提供商报告内容过滤中止。' : '提供商已返回未成功完成的终止状态；具体原因未提供。')
      + (state.modelIssue.billingKnown ? '本次用量已记录，未把部分输出作为成果。' : '本次用量尚未确认，保留原计量记录。')
      + '已保存的草稿和材料保留；需按失败原因恢复原任务，不必重新提交材料。', tone: 'warning' }
  if (state.unresolvedUnknown && state.completedAfterInterruption) return {
    title: '最近 ' + state.completedAfterInterruption + ' 项工作已完成，另有任务待恢复',
    description: '当前没有在途模型请求。较早任务的未知调用仍需分别核对，不表示后续已提交的成果再次中断。待恢复任务：'
      + (state.callHistory?.recoveryTasks?.map(task => task.title).join('、') || '查看工作记录')
      + '。可在当前工作的“继续工作”中核对调用及恢复条件；已完成成果和全部未知费用记录保留。', tone: 'waiting' }
  if (state.unresolvedUnknown) return { title: '模型连接中断，结果待核对', description: '请求未得到可确认的完成结果，用量也可能尚未确认。已有草稿和材料保留。可在当前工作的“继续工作”中核对调用并授权续接；普通“继续”消息只会保存，不会自动解除未知调用保护。', tone: 'warning' }
  if (state.paused) return { title: state.results ? '已有可审阅结果 · 处理已暂停' : state.materials ? '材料已准备 · AI 处理已暂停' : '处理已暂停',
    description: '这是处理开关暂停，不代表提交失败。浏览和下载不会调用 AI；需要继续时，请在“运行管理”的暂停开关中恢复。此页不会自动恢复或重试。', tone: 'paused' }
  if (state.providerReadiness?.state === 'waiting') return { title: '模型服务等待处理', description: providerReadinessText(state.providerReadiness), tone: 'warning' }
  if (state.skillRepairs?.length) return { title: 'Skill 草稿提交受阻，可修复续跑', description: state.skillRepairs[0]!.reason + ' 在工作详情的“修复与续跑”中从已保存草稿恢复。', tone: 'warning' }
  if (state.taskContinuations?.length && !state.runningTasks) return { title: '任务受阻，等待处理后续跑', description: (state.taskContinuations[0]!.scopeChange?.reason ?? state.taskContinuations[0]!.reason) + ' 在工作详情的“修复与续跑”中查看原因并续接原任务。', tone: 'warning' }
  if (state.failed) return { title: '任务未完成，需要处理原因', description: '输入和检查点已保留。先查看下方失败原因，不要把再次提交整个目录当作恢复。', tone: 'warning' }
  if (state.delegation?.state === 'paused') return { title: '委托已暂停', description: '已停止派发新工作，已有成果与在途调用记录保留。可在对话中的委托信息里继续。', tone: 'paused' }
  if (state.runningTasks) return { title: 'AI 正在处理', description: '当前没有在途模型请求，任务正在衔接或执行工具。下方展示实际任务和最近活动；刷新只检查状态。', tone: 'running' }
  if (state.routingBlocker) return { title: '任务衔接受阻，尚未完成', description: state.routingBlocker.reason + (state.routingBlocker.code === 'shared_coordinator_unknown' ? ' 已保存成果保留。' : ' 已保存成果保留，可在工作详情的“修复与续跑”中处理。'), tone: 'warning' }
  if (state.pendingReviewHandoffs) {
    const coordinator = state.callHistory?.coordinatorSessionId
    const needsRecovery = coordinator && state.callHistory?.recoveryTasks?.some(task => task.sessionId === coordinator)
    const issue = state.reviewDispatchIssue
    return { title: issue && !needsRecovery ? '成果复核暂缓派发' : '成果复核已交办，等待派发',
      tone: issue && !needsRecovery ? 'warning' : 'waiting', reviewDispatchAction: needsRecovery ? 'recovery' : undefined,
      description: '还有 ' + state.pendingReviewHandoffs + ' 项已交办的复核等待派发。'
        + (needsRecovery ? '主 Agent 有调用结果或费用待核对。点「详情 ↗」查看「继续工作」。'
          : issue ?? 'DT 会按原交办范围自动续派。可在「成果待复核」查看进度。') }
  }
  const waiting = state.activities?.find(item => item.state === 'waiting' && item.currentGoal !== false)
  if (state.tasks && (!waiting || state.activities?.some(item => item.state === 'pending' && item.currentGoal !== false)))
    return { title: '调查已排队，等待处理', description: '调查已保存，等待调度。可在详情查看进度。', tone: 'waiting' }
  if (waiting) return { title: '有任务等待处理', description: waiting.title + '：' + waiting.step, tone: 'waiting' }
  if (state.delegation?.delivery?.stage === 'check' && state.delegation.delivery.needsEvidenceCount) return {
    title: '独立核验已提交，Skill 待补充依据', description: '核验结果已保存。有支持的辅助能力和待补充依据请见成果；后续任务尚未完成，受限试用和正式发布分别记录。', tone: 'waiting' }
  if (state.delegation?.delivery?.pending) return {
    title: state.delegation.delivery.stage === 'discovery' ? '委托尚未完成：Skill 尚未生成' : state.delegation.delivery.stage === 'check' ? '委托尚未完成：Skill 待独立核验' : '委托尚未完成：Skill 待行为试用',
    description: '已完成的子任务和缺口报告保留，但尚未交付可试用的 Skill。系统应先处理授权来源和受影响路径；仅在确实缺少权限或关键事实时提出具体等待原因。请查看对话和工作记录。', tone: 'waiting' }
  if (state.recentCompletedCount) return { title: '最近 ' + state.recentCompletedCount + ' 项任务已完成',
    description: '最近任务的结果已保存，当前可以接收新工作。', tone: 'ready' }
  if (state.questions) return { title: '需要你补充业务信息', description: '已有可读结果与待确认问题。请先看结论和限制，再补充相关问题；补充可能触发 AI 复核。', tone: 'waiting' }
  if (state.results) return { title: '已有可审阅结果', description: '先阅读答案、适用条件和证据，再区分 AI 核验、系统发布及人工确认。系统发布不等于生产批准。', tone: 'ready' }
  if (state.materials) return { title: '材料已保存，尚无调查结论', description: '准备材料不等于 AI 已完成调查。请核对模型与运行状态，再决定下一步。', tone: 'waiting' }
  if (state.delegation) return { title: state.delegation.hasReply ? '等待具体来源或必要信息' : '委托已保存，等待主 Agent 理解目标', description: state.delegation.hasReply ? '请查看对话中的具体问题；系统尚未取得业务依据，不需要预先整理完整业务答案。' : '系统将识别目标和可用来源，能从材料解决的问题先自行调查。若处理开关暂停或模型不可用，会保留委托并说明原因。', tone: 'waiting' }
  return { title: '下一步：添加聊天、图片或文档', description: '事项已保存。选择同一主题的资料文件夹，核对处理范围后再提交调查。', tone: 'ready' }
}
/** Navigation advice only; never starts, retries or approves work. */
export function nextWorkbenchAction(state: WorkbenchState): { view: WorkbenchView; label: string; description: string; fragment?: string } {
  if (state.readOnly) return { view: state.hasSkills ? 'skills' : 'results', label: '查看与下载已有成果', description: '当前为只读恢复模式；可以核读历史成果，不能发起调查、核验或试用。' }
  if (state.activeCalls || state.runningTasks) return { view: 'progress', label: '查看正在执行的任务', description: '查看具体任务、当前步骤和最近活动；无需重复提交材料。' }
  if (state.modelIssue || state.unresolvedUnknown || state.providerReadiness?.state === 'waiting' || state.failed)
    return { view: 'progress', label: '查看等待或失败原因', description: '先核对原任务及调用记录，再按原因恢复。保留已有结果，不必重新导入整个目录。' }
  if (state.tasks) return { view: 'progress', label: '查看已提交任务', description: state.paused ? '任务已保存，处理开关当前暂停；查看进度中的处理原因，不要重复提交。' : '任务已保存并等待处理；查看派发和执行记录。' }
  if (state.activities?.some(item => item.state === 'waiting' && item.currentGoal !== false))
    return { view: 'progress', label: '查看任务在等什么', description: '查看具体任务及其等待原因。' }
  if (state.needsRevalidation) return { view: 'results', fragment: 'change-impact', label: '核对受影响结果并复核', description: '逐项查看变化来源、影响范围和复核进度。历史结果仍可阅读，但不能替代当前有效结论。' }
  if (state.paused && state.results) return { view: 'results', label: '阅读当前结果', description: '处理已暂停，仍可阅读结论、适用条件和原文依据；浏览不会恢复任务。' }
  if (state.hasSkills) return { view: 'skills', label: '查看 Skill 与逐能力试用资格', description: '核读规则、适用条件和缺口，选择本次要试用的能力。草案、受限试用和正式发布分别记录。' }
  if (state.results) return { view: 'results', label: '阅读当前结果', description: '先核对结论、推理与证据，再决定哪些知识适合编制 Skill；下载无需先看技术日志。' }
  if (state.questions) return { view: 'questions', label: '查看必要追问及已有补充', description: '核对问题的依据与原因；提供已知事实，不需要预先给出完整业务答案。' }
  if (state.materials) return { view: 'progress', label: '查看调查进度', description: '材料已经保存。核对是否已提交调查，以及运行开关和模型状态，不需要再次填写整个目录。' }
  return { view: 'materials', label: '添加资料文件夹', description: '提交已有聊天、图片、文档或视频链接，核对范围后开始调查。材料可以不完整，推断会保留依据与适用边界。' }
}
export function workbenchStatus(state: WorkbenchState, caseId: string): WorkbenchStatus {
  const revalidationDescription = [
    state.revalidationInProgress ? state.revalidationInProgress + ' 项已提交或处理中。' : '',
    state.revalidationVerifying ? state.revalidationVerifying + ' 项等待独立核验。' : '',
    state.revalidationWaiting ? state.revalidationWaiting + ' 项等待补充或处理。' : '',
  ].join('')
  return { ...statusText(state), caseId, configured: state.configured, needsRevalidation: state.needsRevalidation,
    revalidationCount: state.revalidationCount ?? 0, ...(revalidationDescription ? { revalidationDescription } : {}),
    activities: state.activities ?? [], callHistory: state.callHistory, hasSkills: state.hasSkills, lastActivityAt: state.lastActivityAt,
    caseControl: state.caseControl,
    canContinue: state.caseControl?.phase !== 'stopped' && state.caseControl?.phase !== 'stopping' && !!state.delegation && state.delegation.state === 'active' && !state.readOnly && !state.paused && !state.activeCalls && (!state.tasks || !!state.skillRepairs?.length || !!state.taskContinuations?.length) && !state.runningTasks
      && !state.modelIssue && !state.callHistory?.recoveryTasks?.length && !state.unresolvedUnknown
      && !!(state.skillRepairs?.length || state.taskContinuations?.length || state.routingBlocker || state.delegation.delivery?.pending || state.failed) }
}
export function guidedWorkbench(input: {
  cases: WorkCase[]; current?: WorkCase; token: string; view: WorkbenchView; state?: WorkbenchState;
  nameHistory?: ReturnType<typeof caseNameHistory>; initialDetail?: string; focusedRevalidation?: boolean; slots?: Partial<Record<WorkbenchView, string>>; context?: string; downloads?: string; conversation?: string; resultSummary?: string; knowledge?: { html: string; count: number }; knowledgeGraph?: string; skillGraph?: string
}): string {
  const { current, cases, token, view, state, slots = {} } = input
  const nameStates = { exploring: '探索中', focused: '已聚焦', final: '已定版', manual: '手工命名' }
  const names = input.nameHistory
  const nameHistory = current && names?.length ? '<details data-case-name-history><summary>命名记录 · ' + e(nameStates[names[0]!.state]) + '</summary><ol>' +
    names.map(item => '<li><strong>' + e(item.title) + ' · ' + e(nameStates[item.state]) + '</strong><p>' + e(item.reason) + '</p>' +
      (item.knowledgeRevisionIds?.map((id, index) => '<a class="button secondary" href="' + e(viewUrl(current.id, 'work', { selected: id })) + '#knowledge-detail">查看依据 ' + (index + 1) + '</a> ').join('') ?? '') + '</li>').join('') +
    '</ol></details>' : ''
  const caseLinks = cases.map(item => '<a data-matter-id="' + e(item.id) + '" class="dt-matter matter' + (current?.id === item.id ? ' active' : '') + '" href="' + e(viewUrl(item.id, 'overview')) + '"' + (current?.id === item.id ? ' aria-current="page"' : '') + '><i class="dot" aria-hidden="true"></i><span class="name">' + e(item.title) + '</span><span class="dt-matter-grip" aria-hidden="true">⠿</span>' + (current?.id === item.id ? uiIcon('chevron') : '') + '</a>').join('')
  const newLink = '<a class="button secondary new-case" href="' + WORKBENCH + '#delegation-entry">' + uiIcon('plus') + '新建工作</a>'
  const sidebar = '<aside class="dt-sidebar sidebar"><a class="dt-brand brand" href="' + WORKBENCH + '">' + uiLogo + '<span>DeepTacit</span></a>' + newLink + '<div class="dt-nav-label side-label">我的事项</div><nav class="dt-matters matters">' + (caseLinks || '<p class="dt-muted">从一个业务目标开始。</p>') + '</nav><div class="dt-sidebar-foot side-bottom"><div style="display:flex;align-items:center;gap:8px"><span class="avatar">W</span><span>个人工作空间</span></div>' + '<button type="button" class="side-settings" data-tacit-workspace-info aria-label="工作空间说明">' + uiIcon('settings') + '</button>' + '</div></aside>'

  const notifications = '<details class="dt-notification-center" data-tacit-notification-center><summary aria-label="消息中心" title="消息中心"><svg class="dt-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Z"/><path d="M10 21h4"/></svg><span data-tacit-notification-badge hidden></span></summary><section aria-label="最近系统消息"><h2>消息中心 <small>最近 10 条</small></h2><ol data-tacit-notification-list><li>暂无系统消息</li></ol></section></details>'
  const chatToggle = current && view === 'overview'
    ? '<button type="button" class="dt-chat-toggle chat-toggle" data-tacit-chat-toggle aria-label="对话" title="对话" aria-controls="dt-conversation-panel" aria-expanded="true">'
      + uiIcon('chat') + '</button>' : ''
  const sourceCount = state?.materials ?? 0
  const sourcesLink = current ? '<a class="dt-sources-link top-source" data-tacit-drawer="信息源" aria-label="信息源，'
    + sourceCount + ' 份材料" title="信息源" href="' + e(viewUrl(current.id, 'materials')) + '">'
    + uiIcon('source') + '<span class="dt-source-count source-count" data-tacit-material-count>' + sourceCount + '</span></a>' : ''
  const header = '<header class="dt-topbar topbar"><div class="dt-title title-stack"><p class="eyebrow">DEEPTACIT / ' + (current ? '工作空间' : '新的开始') + '</p>' + (current ? '<div class="dt-title-row title-row"><h1 data-case-display-title>' + e(current.title) + '</h1><a class="dt-edit-title plain-icon" data-tacit-open-settings href="' + e(viewUrl(current.id, 'overview')) + '#matter-settings" aria-label="修改事项名称" title="修改事项名称">' + uiIcon('edit') + '</a></div>' : '') + '</div><div class="dt-top-actions top-actions">' + chatToggle + notifications + sourcesLink + '</div></header>'
  let content: string
  if (!current || !state) {
    content = '<section class="dt-welcome new-start" id="delegation-entry"><div class="dt-welcome-inner new-start-inner">' + uiLogo + '<h2>和 DeepTacit 一起工作</h2><p>说出你想解决的问题。已有知识会沉淀为 Tacit 知识，可复用的方法再编成可执行 Skill。</p>' + delegationForm(token).replace('dt-composer"', 'dt-composer composer"').replace('placeholder="和DeepTacit一起工作"', 'placeholder="例如：帮我理清生产验收规则，并整理成可用的 Skill。"') + '</div></section>'
  } else if (view === 'overview') {
    const conversation = input.conversation ?? '<section id="delegation-conversation" class="dt-conversation"><h2>对话</h2><div class="wb-conversation"><p class="dt-conversation-empty">' + e(current.objective) + '</p></div>' + (state.readOnly ? '<p>当前为只读模式。</p>' : delegationForm(token, current)) + '</section>'
    const skillCount = (input.downloads?.match(/class="dt-result-card(?:\s|")/g) ?? []).length
    const knowledge = input.knowledge ?? { html: '<div class="dt-output-empty"><h3>尚未形成业务知识</h3><p>调查提交后，这里会显示有依据的知识。</p></div>', count: 0 }
    const graphSwitch = (kind: string, label: string) => '<div class="view-switch" data-output-view-controls="' + kind + '"' + (kind === 'skills' ? ' hidden' : '') + ' title="' + label + '" aria-label="' + (kind === 'knowledge' ? '知识' : 'Skill') + '展示方式"><button type="button" data-output-view="' + kind + ':list" aria-pressed="true">列表</button><button type="button" data-output-view="' + kind + ':graph" aria-pressed="false">图谱</button></div>'
    const outputControls = '<div class="dt-output-tools" data-tacit-output-ui><div class="knowledge-tools"><div class="filter-row" role="group" aria-label="知识筛选"><button class="filter" type="button" data-knowledge-filter="all" aria-pressed="true">全部</button><button class="filter" type="button" data-knowledge-filter="verified" aria-pressed="false">已核验</button><button class="filter" type="button" data-knowledge-filter="partial" aria-pressed="false">局部待补充</button></div><div class="dt-knowledge-tool-actions"><div class="dt-knowledge-lifecycle-tabs" role="group" aria-label="知识状态"><button type="button" data-knowledge-lifecycle-filter="active" aria-label="当前" title="当前" aria-pressed="true">' + uiIcon('inbox') + '</button><button type="button" data-knowledge-lifecycle-filter="archived" aria-label="已归档" title="已归档" aria-pressed="false">' + uiIcon('archive') + '</button><button type="button" data-knowledge-lifecycle-filter="deleted" aria-label="已删除" title="已删除" aria-pressed="false">' + uiIcon('trash') + '</button></div><button class="search-icon" type="button" data-tacit-search-toggle aria-label="搜索 Tacit 知识" aria-expanded="false" aria-controls="dt-knowledge-search">' + uiIcon('search') + '</button></div></div><label class="dt-sr-only" for="dt-knowledge-search">搜索知识内容</label><input id="dt-knowledge-search" class="search-box" type="search" data-tacit-knowledge-search placeholder="搜索规则、业务对象或条件" autocomplete="off" hidden></div>'
    const updated = state.lastResultAt ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(state.lastResultAt)) : ''
    content = '<div class="dt-current-work work-area">' + renderCurrentWorkStatus(workbenchStatus(state, current.id)) + '</div><div class="dt-workspace body-grid">' +
      '<section class="dt-results result-panel" id="delegation-results" aria-label="事项成果"><div class="dt-result-head result-head"><div class="dt-results-heading result-title"><h2>成果</h2><span class="result-update">' + (updated ? '最近更新 · ' + e(updated) : '') + '</span></div>' +
      '<div class="dt-result-navigation"><div class="dt-output-tabs result-tabs" role="tablist" aria-label="成果类型"><button class="result-tab" type="button" id="dt-tab-knowledge" role="tab" aria-selected="true" aria-controls="dt-output-knowledge" data-tacit-output-tab="knowledge">' + uiIcon('knowledge') + 'Tacit 知识 <span class="result-count">' + knowledge.count + '</span></button><button class="result-tab" type="button" id="dt-tab-skills" role="tab" aria-selected="false" aria-controls="dt-output-skills" data-tacit-output-tab="skills" tabindex="-1">' + uiIcon('skill') + '可执行 Skill <span class="result-count">' + skillCount + '</span></button></div><div class="dt-result-views">' + graphSwitch('knowledge', '理解规则，也能回查它为何成立') + graphSwitch('skills', '从能力到交付，查看方法与依赖') + '</div></div></div>' +
      '<div class="dt-result-scroll result-scroll" data-tacit-live-container><section class="dt-output-section" id="dt-output-knowledge" role="tabpanel" aria-labelledby="dt-tab-knowledge" data-tacit-output-panel="knowledge" data-tacit-live-container>' + outputControls + '<div class="dt-knowledge-grid knowledge-list" data-output-list="knowledge">' + knowledge.html + '</div><p data-tacit-no-matches hidden>没有匹配的知识</p><div class="dt-reference-graph" data-output-graph="knowledge" hidden>' + (input.knowledgeGraph ?? '<p class="empty">尚未形成可显示的图谱。</p>') + '</div></section>' +
      '<section class="dt-output-section" id="dt-output-skills" role="tabpanel" aria-labelledby="dt-tab-skills" data-tacit-output-panel="skills" data-tacit-live-container hidden>' + '<div data-output-list="skills">' + (input.downloads || '<div class="source-skill-empty">' + uiIcon('skill') + '<h3>尚未生成 Skill</h3><p>编制完成后，这里展示可使用的 Skill。</p></div>') + '</div><div class="dt-reference-graph" data-output-graph="skills" hidden>' + (input.skillGraph ?? '<p class="empty">编制完成后，这里展示 Skill 的能力与交付路径。</p>') + '</div></section></div>' +
      '<footer class="dt-output-foot result-bottom"><a data-tacit-drawer="信息源" href="' + e(viewUrl(current.id, 'materials')) + '"><i aria-hidden="true"></i><span>已关联 <span data-tacit-material-count>' + sourceCount + '</span> 份材料</span></a></footer></section>' +
      '<section class="dt-center conversation-panel" id="dt-conversation-panel" aria-label="与 DeepTacit 对话"><header class="dt-conversation-heading conversation-heading"><span class="conversation-label">对话</span><button type="button" class="plain-icon" data-tacit-chat-close aria-label="收起对话" title="收起对话">' + uiIcon('close') + '</button></header>' + conversation + '</section></div>'

  } else if (input.focusedRevalidation) {
    content = '<section class="dt-secondary-view"><a class="dt-view-back button secondary" href="' + e(viewUrl(current.id, 'overview')) + '">← 返回对话与成果</a>' + (slots[view] ?? '') + '</section>'
  } else {
    const labels: [WorkbenchView, string][] = [['overview', '对话与成果'], ['materials', '信息来源'], ['progress', '工作记录'], ['results', '成果与依据'], ['questions', '待确认判断'], ['work', '调查与编制'], ['skills', '技能'], ['advanced', '核验与历史']]
    content = '<section class="dt-secondary-view"><a class="dt-view-back button secondary" href="' + e(viewUrl(current.id, 'overview')) + '">← 返回对话与成果</a><details><summary>切换深入阅读内容</summary><nav class="wb-tabs">' + labels.map(([key, label]) => '<a class="button secondary" href="' + e(viewUrl(current.id, key)) + '"' + (view === key ? ' aria-current="page"' : '') + '>' + label + '</a>').join('') + '</nav></details>' + renderWorkbenchStatus(workbenchStatus(state, current.id)) + (slots[view] ?? '') + '</section>'
  }
  const dialog = '<dialog class="dt-drawer" aria-labelledby="dt-drawer-title"><header class="dt-drawer-header"><button type="button" class="dt-drawer-back" data-tacit-drawer-back hidden>' + uiIcon('back') + '<span></span></button><h2 id="dt-drawer-title">详情</h2><div class="dt-drawer-toolbar"><button type="button" class="dt-icon-button" data-tacit-drawer-close aria-label="关闭详情">' + uiIcon('close') + '</button></div></header><p class="dt-drawer-message" role="status" hidden></p><div class="dt-drawer-content"></div></dialog>'
  return workbenchDocument('DeepTacit · ' + e(current?.title ?? '工作台'), sidebar + '<div class="dt-main workspace">' + header + (input.context ? '<p class="notice" role="status">' + e(input.context) + '</p>' : '') + content + '</div>' + dialog + (current ? '<dialog class="dt-settings-dialog" aria-labelledby="dt-settings-title"><header><h2 id="dt-settings-title">事项设置</h2><button type="button" class="dt-icon-button" data-tacit-close-settings aria-label="关闭设置">' + uiIcon('close') + '</button></header>' + (state?.readOnly ? '<p>当前为只读模式。</p>' : caseForm(token, current)) + nameHistory + '</dialog>' : ''))
    .replace('<html lang="zh-CN">', '<html lang="zh-CN" data-tacit-surface>')
    .replace('<main>', '<main class="dt-shell dt-exact app"' + (input.initialDetail ? ' data-tacit-initial-detail="' + e(input.initialDetail) + '"' : '') + (current && state ? ' data-tacit-poll-url="' + WORKBENCH + '/status?' + e(new URLSearchParams({ case: current.id })) + '" data-tacit-revision="' + e(state.contentRevision ?? state.revision) + '"' + (' data-tacit-poll-mode="' + (['overview', 'progress'].includes(view) ? 'progress' : 'status') + '"') : '') + '>')
}
