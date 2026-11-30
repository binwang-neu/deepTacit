import type { Runtime } from '../../app/runtime.ts'
import { escape } from '../page.ts'
import { platformLink, workbenchSessionTarget } from '../platform-navigation.ts'
import { renderVerificationProgress, workbenchActivityStates } from '../workbench-status.ts'
import { safeText } from '../data-policy.ts'
import type { CallReservation } from './budget.ts'
import { coordinatorSessions } from './coordinator.ts'
import type { DomainRepository } from './repository.ts'
import { workbenchActivities } from './workbench-activity.ts'
import { viewUrl, workbenchDrawerParent, type WorkbenchState } from './workbench-view.ts'

const dateTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const time = (at: string) => '<time datetime="' + escape(at) + '">' + escape(dateTime.format(new Date(at))) + '</time>'

/** A read-only view of an existing case-bound task or coordinator session. */
export function workbenchSessionDetail(runtime: Runtime, repository: DomainRepository, caseId: string, sessionId: string,
  calls: CallReservation[], state: WorkbenchState): string {
  const e = escape
  const progress = viewUrl(caseId, 'progress')
  const back = workbenchDrawerParent(progress, '当前工作')
  const task = repository.projections(caseId).findLast(item => item.caseId === caseId && item.sessionId === sessionId)
  const activity = workbenchActivities(runtime, repository, caseId, task ? [task] : [], calls).find(item => item.sessionId === sessionId)
  const lastCaseCall = calls.findLast(call => call.caseId === caseId && call.sessionId === sessionId)
  const isolated = runtime.coordinatorId?.(caseId)
  const registeredCoordinator = isolated === sessionId && isolated !== runtime.masterId && !!repository.store.db.prepare(
    'SELECT 1 FROM tacit_domain_meta WHERE key=? AND value=?').get('case-coordinator:' + sessionId, caseId)
  if (!activity && !(lastCaseCall && coordinatorSessions(runtime, caseId).includes(sessionId)) && !registeredCoordinator)
    return '<article class="wb-session-detail">' + back + '<h2>会话不可用</h2><p>当前事项中没有可查看的会话记录。</p></article>'

  const ticket = task && runtime.store.tickets.get(task.ticketId)
  const assignment = ticket?.assignments.find(item => item.id === task?.assignmentId)
  const binding = task?.assignmentId && repository.binding(task.ticketId, task.assignmentId)
  const currentAssignment = !task || !ticket || assignment?.id === ticket.assignments.at(-1)?.id
  const activityState = activity?.state ?? 'waiting'
  const recoveredCall = state.callHistory?.recoveryTasks?.some(item => item.sessionId === sessionId)
  const repair = currentAssignment && task && (state.skillRepairs?.find(item => item.ticketId === task.ticketId) ?? state.taskContinuations?.find(item => item.ticketId === task.ticketId))
  const milestones: { at?: string; label: string; description?: string }[] = []
  const revisions = task ? repository.revisions(caseId).filter(revision => revision.actor === sessionId && revision.origin === 'agent') : []
  if (task && binding) {
    const reads = repository.store.db.prepare(`SELECT json_extract(value,'$.sourceId') AS sourceId, MAX(json_extract(value,'$.at')) AS at
      FROM tacit_read_receipt WHERE case_id=? AND json_extract(value,'$.sessionId')=? AND json_extract(value,'$.ticketId')=?
      GROUP BY sourceId ORDER BY at DESC, sourceId`).all(caseId, sessionId, task.ticketId)
    if (reads.length) {
      const names = reads.slice(0, 3).flatMap(row => {
        const source = repository.latest(caseId, String(row.sourceId))
        const title = source?.kind === 'material' && (source.value as { title?: string }).title
        return title ? [safeText(title)] : []
      })
      milestones.push({ at: String(reads[0]!.at), label: '有读取记录的材料共 ' + reads.length + ' 份',
        description: names.length ? names.join('、') + (reads.length > names.length ? ' 等' : '') : undefined })
    }
  }
  const candidate = revisions.findLast(revision => revision.kind === 'candidate')
  const candidateCheck = candidate && repository.latest(caseId, 'verification-' + candidate.id)
  const independentCheck = candidateCheck?.kind === 'verification' && candidateCheck.origin === 'agent' && candidateCheck.actor !== sessionId &&
    (candidateCheck.value as { candidateRevisionId?: string }).candidateRevisionId === candidate?.id ? candidateCheck : undefined
  const verification = revisions.findLast(revision => revision.kind === 'verification')
  if (candidate) milestones.push({ at: candidate.at, label: '已提交候选成果（第 ' + candidate.revision + ' 版）' })
  const check = independentCheck ?? verification
  if (check) {
    const verdict = (check.value as { verdict?: string }).verdict
    const label = verdict === 'supported' ? '有依据支持' : verdict === 'contradicted' ? '与依据矛盾' : verdict === 'insufficient' ? '依据不足' : undefined
    milestones.push({ at: check.at, label: '已保存独立核验结果', description: label })
  }
  const report = assignment?.report
  milestones.push({ at: ticket?.createdAt, label: '任务已建立' }, { at: assignment?.startedAt, label: '执行已开始' },
    { at: report?.at, label: '执行者已提交进度汇报' },
    { at: currentAssignment ? ticket?.ended?.at : assignment?.endedAt, label: activityState === 'completed' ? '任务已完成' : '本次执行已结束' })
  const timeline = milestones.filter((item): item is typeof item & { at: string } => !!item.at && Number.isFinite(Date.parse(item.at)))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  const latest = activity?.at ?? lastCaseCall?.settledAt ?? lastCaseCall?.at
  const attention = currentAssignment && !ticket?.ended && ticket?.attention?.question
  const stoppedForReason = report?.state === 'blocked' || report?.state === 'failed'
  const briefReason = stoppedForReason && report.summary.length <= 180 ? safeText(report.summary) : undefined
  const ended = ['completed', 'stopped', 'ended'].includes(activityState)
  const next = !currentAssignment ? '这是此任务较早的会话。最新安排见当前工作。'
    : activityState === 'running' ? 'DT 正在处理，你可以稍后查看进展。'
      : activityState === 'pending' ? 'DT 会在任务获调度后开始处理。'
        : ended ? '本次执行已结束，可以查看已有成果。'
          : attention ? '这项任务正在等你确认以下问题。'
            : recoveredCall ? '需要先核对这次模型调用的结果，再决定如何续跑。'
              : repair ? repair.blocked ?? '此任务已有可用的续跑操作，请检查条件后继续。'
                : 'DT 需要核对此任务的等待原因。若有需要你补充的问题，DT 会单独列出。'
  const action = (href: string, label: string) => '<a class="button secondary" href="' + e(href) + '">' + e(label) + '</a>'
  const nextAction = !currentAssignment ? ''
    : ended ? action(viewUrl(caseId, 'results'), '查看已有成果')
      : !['running', 'pending'].includes(activityState) && recoveredCall ? action(progress + (task && state.routingBlocker?.code === 'shared_coordinator_unknown' ? '#model-recovery-workers' : '#model-recovery'), '核对调用记录')
        : !['running', 'pending'].includes(activityState) && repair ? action(progress + '#delegation-continuation', '检查原因并继续') : ''
  const step = !currentAssignment ? '此会话的执行记录已保留。'
    : activityState === 'ended' ? '本次执行已结束，当前任务没有完成记录。'
      : ['waiting', 'failed'].includes(activityState) ? (briefReason ?? (stoppedForReason ? '执行者已报告阻碍，可展开技术详情查看汇报。' : '等待调度或进一步处理。'))
      : activity?.step ?? '等待下一轮协调。'
  const target = workbenchSessionTarget(caseId, sessionId)
  const native = platformLink(target) + '&tacitSession=' + encodeURIComponent(sessionId)
  return '<article class="wb-session-detail" aria-labelledby="work-session-heading">' + back +
    '<header class="wb-session-heading"><div><h2 id="work-session-heading" tabindex="-1">' + e(safeText(activity?.title ?? '主 Agent 协调调查与核验')) + '</h2><p class="meta">' +
    e(activity?.role ?? '任务协调') + ' · ' + e(currentAssignment ? workbenchActivityStates[activityState] : '历史会话') + '</p></div>' +
    '<a class="button secondary" data-tacit-refresh-progress href="' + e(target) + '">刷新详情</a></header>' +
    '<section><h3>当前进度</h3><p>' + e(step) + '</p>' + (latest && Number.isFinite(Date.parse(latest)) ? '<p class="meta">最近更新 · ' + time(latest) + '（北京时间）</p>' : '') +
    (activity ? renderVerificationProgress(activity) : '') + '</section>' +
    '<section><h3>关键进展</h3>' + (timeline.length ? '<ol class="wb-session-timeline">' + timeline.map(item => '<li>' + time(item.at) + '<div>' + e(item.label) +
      (item.description ? '<div class="meta">' + e(item.description) + '</div>' : '') + '</div></li>').join('') + '</ol>'
      : '<p>还没有可展示的进展记录。</p>') + '</section>' +
    '<section><h3>接下来</h3><p>' + e(next) + '</p>' + (attention && !ended && !['running', 'pending'].includes(activityState) ? '<p>' + e(safeText(attention)) + '</p>' : '') +
    (candidate && !independentCheck ? '<p class="meta">此版候选暂无独立核验记录。</p>' : '') + (nextAction ? '<div class="wb-actions">' + nextAction + '</div>' : '') + '</section>' +
    '<details class="wb-session-technical"><summary>技术详情</summary>' + (report ? '<h3>执行者最新汇报</h3><p class="wb-session-report">' + e(safeText(report.summary)) + '</p>' : '') +
    (activity?.lastAction || activity?.round ? '<p>' + e([activity.lastAction, activity.round].filter(Boolean).join(' · ')) + '</p>' : '') +
    (task ? '<p class="meta">任务标识 · ' + e(task.ticketId) + '</p>' : '') + '<p class="meta">会话标识 · ' + e(sessionId) + '</p>' +
    '<a class="button secondary" data-tacit-session="' + e(sessionId) + '" target="_top" href="' + e(native) + '">在 DSH 中打开完整会话 ↗</a></details></article>'
}
