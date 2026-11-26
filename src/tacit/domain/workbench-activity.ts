/** Joins authoritative task/call records with native Session observations. Never advances execution. */
import type { Runtime } from '../../app/runtime.ts'
import { coordinatorSessions } from './coordinator.ts'
import type { CallReservation } from './budget.ts'
import type { RunProjection } from './contracts.ts'
import type { DomainRepository } from './repository.ts'
import { safeText } from '../data-policy.ts'
import { domainDigest } from './repository.ts'
import type { DomainToolContext } from './contracts.ts'
import type { SkillSpec } from '../skills/contracts.ts'
import { procedureReviewTargets } from '../skills/procedure.ts'
import { proposalCheckpoint } from './proposal-recovery.ts'

export interface VerificationProgress {
  rules: { saved: number; total: number }; gaps: { saved: number; total: number }; procedure: { saved: number; total: number }
  submitted: boolean; savedAt?: string
}

export interface WorkbenchActivity {
  ticketId?: string; sessionId?: string; title: string; role: string
  state: 'running' | 'pending' | 'waiting' | 'completed' | 'failed' | 'stopped' | 'ended'
  step: string; at?: string; since?: string; round?: string; lastAction?: string; progress?: string; verificationProgress?: VerificationProgress
  currentGoal?: boolean
}
/** Counts fixed targets, never estimates elapsed-time progress or changes execution state. */
function verificationProgress(repository: DomainRepository, caseId: string, binding: Pick<DomainToolContext, 'skillReviewRequestRevisionId'>, sessionId: string): VerificationProgress | undefined {
  const request = repository.revision(binding.skillReviewRequestRevisionId ?? '')
  if (request?.kind !== 'skill_check_request' || request.caseId !== caseId) return
  const candidate = repository.revision((request.value as { candidateRevisionId: string }).candidateRevisionId)
  if (candidate?.kind !== 'skill_candidate' || candidate.caseId !== caseId) return
  const specRevision = repository.revision((candidate.value as { specRevisionId: string }).specRevisionId)
  const spec = (specRevision?.value as { spec?: SkillSpec } | undefined)?.spec
  if (specRevision?.kind !== 'skill_spec' || specRevision.caseId !== caseId || !spec) return
  const checkpoint = repository.latest(caseId, 'skill-check-draft-' + domainDigest([request.id, sessionId]))
  const draft = checkpoint?.kind === 'skill_check_draft' ? checkpoint.value as {
    requestRevisionId: string; candidateRevisionId: string; checkerSessionId: string
    checks: { ruleId: string }[]; gapChecks: { questionId: string }[]; procedureChecks: { targetId: string }[]
  } : undefined
  if (draft && (draft.requestRevisionId !== request.id || draft.candidateRevisionId !== candidate.id || draft.checkerSessionId !== sessionId)) return
  const final = repository.latest(caseId, 'skill-check-' + request.id)
  const result = final?.kind === 'skill_check' && final.actor === sessionId
    && (final.value as { candidateRevisionId: string }).candidateRevisionId === candidate.id
    ? final.value as NonNullable<typeof draft> : undefined
  const saved = result ?? draft
  const count = (ids: string[], savedIds: string[]) => ({ total: ids.length, saved: new Set(savedIds.filter(id => ids.includes(id))).size })
  return { rules: count(spec.rules.map(item => item.id), saved?.checks.map(item => item.ruleId) ?? []),
    gaps: count(spec.schema === 'deeptacit.skill-spec.v3' ? spec.questions.map(item => item.id) : [], saved?.gapChecks?.map(item => item.questionId) ?? []),
    procedure: count(spec.procedure ? procedureReviewTargets(spec.procedure, spec.delivery).map(item => item.id) : [], saved?.procedureChecks?.map(item => item.targetId) ?? []),
    submitted: !!result, savedAt: result ? final!.at : checkpoint?.at }
}
const roles: Record<string, string> = { investigator: '调查', verifier: '独立核验', skill_author: 'Skill 编制', skill_checker: '规则核验', skill_consumer: 'Skill 试用', skill_judge: '行为评测' }
const tools: Record<string, string> = { tacit_media: '分析音轨或核读视频时间帧', tacit_guitar_score: '保存吉他谱和左右手说明', tacit_guitar_score_read: '核读吉他谱草案', tacit_read: '读取原文', tacit_image: '读取原图', tacit_search: '检索材料', tacit_work_graph: '查询图谱', tacit_coverage: '检查材料覆盖', tacit_candidate: '读取候选', tacit_revalidation: '读取复核目标及依赖', tacit_propose: '提交图谱与知识候选', tacit_verify: '提交逐项核验', tacit_report: '汇报任务结果', tacit_link: '读取关联链接', tacit_evidence: '登记证据', tacit_skill_draft_save: '保存 Skill 草稿', tacit_skill_draft_commit: '提交 Skill 候选', tacit_event: '读取业务事件与路由上下文', tacit_route: '派发调查或核验任务', tacit_publish: '发布已核验候选', tacit_impact: '核查变更影响', tacit_materials: '浏览材料目录', tacit_observation: '登记原图观察', tacit_skill_draft: '读取 Skill 草稿', tacit_skill_context: '读取 Skill 业务依据', tacit_skill_propose: '提交 Skill 候选' }
const toolLabel = (name: string) => tools[name] ?? '执行工具 ' + name
Object.assign(tools, { tacit_skill_check_draft: '读取核验检查点', tacit_skill_check_save_batch: '保存逐项核验检查点', tacit_skill_check_commit: '提交完整独立核验' })
Object.assign(tools, { tacit_proposal: '定向修正并提交已保存成果' })
const stamp = (value: unknown): string | undefined => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(n) && n >= 0 && n <= 8.64e15 ? new Date(n).toISOString() : undefined
}
export function workbenchActivities(runtime: Runtime, repository: DomainRepository, caseId: string, tasks: RunProjection[], calls: CallReservation[]): WorkbenchActivity[] {
  const project = (sessionId: string | undefined, base: WorkbenchActivity, blockedReport = false, correction?: string): WorkbenchActivity => {
    const observation = sessionId ? runtime.sessions?.activity?.(sessionId) : undefined
    const call = [...calls].reverse().find(call => call.sessionId === sessionId && ['reserved', 'dispatched'].includes(call.state))
    const at = [base.at, observation?.at, call && stamp(call.dispatchedAt ?? call.at)].filter((value): value is string => !!value).sort().at(-1)
    const item = { ...base, at, sessionId }
    const lastAction = [base.lastAction, observation?.lastTool
      ? (observation.lastTool.failed ? '最近工具返回错误：' : '最近完成：') + toolLabel(observation.lastTool.name) : undefined].filter(Boolean).join('；') || undefined
    // Ticket completion/stop is authoritative even if an obsolete Agent still has buffered events.
    if (['completed', 'failed', 'stopped', 'ended'].includes(base.state)) return item
    if (call) return { ...item, state: 'running', step: correction ? '正在修正成果：' + correction + '；等待模型响应' : call.state === 'dispatched' ? '正在请求模型，等待响应' : '模型请求已预留，等待发送', since: stamp(call.dispatchedAt ?? call.at), round: observation?.step !== undefined ? '第 ' + observation.turn + ' 轮 · 第 ' + observation.step + ' 步' : undefined,
      lastAction }
    if (blockedReport && !observation?.running) return { ...item, state: 'waiting',
      step: '任务受阻：' + (base.progress?.slice(0, 500) ?? '执行者已报告阻断原因') + '；请在“检查原因并继续”中处理后续跑原任务' }
    if (base.state !== 'running') return item
    if (!observation?.running) return { ...item, state: 'waiting', step: '任务记录为运行中，但当前 Session 未执行；等待调度或后续输入，可查看会话详情' }
    const step = observation.phase === 'tools' && observation.tools?.length ? observation.tools.map(tool => toolLabel(tool.name)).join('、')
      : observation.phase === 'model_returned' ? '模型已返回，正在衔接后续步骤'
      : observation.phase === 'retry' ? 'Harness 正在等待或处理模型重试'
      : observation.phase === 'between_steps' ? '正在衔接下一步' : '正在准备执行上下文'
    return { ...item, step, round: observation.step !== undefined ? '第 ' + observation.turn + ' 轮 · 第 ' + observation.step + ' 步' : undefined,
      lastAction }
  }
  const items = tasks.map(task => {
    const ticket = runtime.store.tickets.get(task.ticketId), assignment = ticket?.assignments.find(a => a.id === task.assignmentId)
    const binding = task.assignmentId ? repository.binding(task.ticketId, task.assignmentId) : undefined
    const state = ticket?.ended ? ticket.ended.outcome === 'completed' ? 'completed' : ticket.ended.outcome === 'stopped' ? 'stopped' : 'ended'
      : task.status === 'running' ? 'running' : task.status === 'pending' ? 'pending' : task.status === 'failed' ? 'failed' : task.status === 'completed' ? 'completed' : task.status === 'ended' ? 'ended' : 'waiting'
    const checkpoint = binding?.role === 'skill_checker' ? repository.latest(caseId,
      'skill-check-draft-' + domainDigest([binding.skillReviewRequestRevisionId, task.sessionId])) : undefined
    const draft = checkpoint?.kind === 'skill_check_draft' ? checkpoint.value as { checks: unknown[]; gapChecks: unknown[]; procedureChecks: unknown[] } : undefined
    const counts = binding?.role === 'skill_checker' && task.sessionId ? verificationProgress(repository, caseId, binding, task.sessionId) : undefined
    const proposal = binding?.role === 'investigator' ? proposalCheckpoint(repository, binding) : undefined
    const correcting = proposal && proposal.value.status !== 'submitted'
    const correction = !correcting ? undefined : /scope differs|业务轨迹/.test(proposal.value.failure) ? '核对业务轨迹与工作项的适用范围'
      : /提交目标|Object kind|Revision conflict/.test(proposal.value.failure) ? '核对候选保存位置与版本'
        : /引用|cited|Citation|read.*region/i.test(proposal.value.failure) ? '核对原文引用与读取记录' : '核对提交校验问题'
    return project(task.sessionId, { ticketId: task.ticketId, title: ticket?.title ?? '调查任务', role: roles[binding?.role ?? ''] ?? '执行', state,
      ...(counts ? { verificationProgress: counts } : {}),
      ...(draft ? { lastAction: '核验检查点第 ' + checkpoint!.revision + ' 版已保存：' + draft.checks.length + ' 条规则、'
        + draft.gapChecks.length + ' 个缺口、' + draft.procedureChecks.length + ' 个规程目标；检查点不代表最终核验提交。' } : {}),
      ...(proposal ? { lastAction: proposal.value.status === 'submitted' ? '成果已从检查点提交；独立核验状态见成果。'
        : '提交校验未通过，成果检查点第 ' + proposal.revision.revision + ' 版已保存；' + correction + '，保留其余已写内容。' } : {}),
      ...(assignment?.report?.summary ? { progress: safeText(assignment.report.summary).slice(0, 2000) } : {}),
      step: state === 'running' ? '任务已启动，等待新的 Session 活动记录' : state === 'pending' ? '任务已排队，等待调度'
        : state === 'completed' ? '本次任务已完成；不代表业务验收或发布通过' : state === 'stopped' ? '本次任务已停止；已有结果和调用记录保留，不会自动重跑'
          : state === 'ended' ? '本次任务已结束，未计作完成；请查看会话中的处理结果' : state === 'failed' ? '任务失败，需查看失败原因'
          : task.reason ? '等待处理：' + task.reason.slice(0, 240) : '等待补充信息或主 Agent 后续处理',
      at: [stamp(ticket?.ended?.at ?? assignment?.report?.at ?? assignment?.deliveredAt ?? assignment?.createdAt ?? ticket?.updatedAt), checkpoint?.at, proposal?.revision.at]
        .filter((at): at is string => !!at).sort().at(-1) }, !!assignment?.report && ['blocked', 'failed'].includes(assignment.report.state), correction)
  })
  // The first native inbox claim precedes the model reservation. Show that real
  // preparation too, but resolve the claimed immutable event to this exact case.
  for (const sessionId of coordinatorSessions(runtime, caseId)) {
    const coordinator = runtime.sessions?.activity?.(sessionId)
    const preparingHere = coordinator?.running && coordinator.inputEventIds?.some(id => repository.event(id)?.caseId === caseId)
    if (preparingHere || calls.some(call => call.sessionId === sessionId && ['reserved', 'dispatched'].includes(call.state)))
      items.push(project(sessionId, { title: '主 Agent 协调调查与核验', role: '任务协调', state: 'running', step: '正在组织下一步' }))
  }
  const active = items.filter(item => ['running', 'pending'].includes(item.state))
  const recent = items.filter(item => !['running', 'pending'].includes(item.state)).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, active.length ? 1 : 3)
  return [...active.slice(0, 61), ...recent]
}
