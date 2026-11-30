import { requestWorkTask } from '../work-graph/tasks.ts'
import { assertCaseRunning, caseIsStopped } from './case-control-state.ts'
/** Product recovery through the original Engine/Session. No code execution or retry loop. */
import { z } from 'zod'
import type { Runtime } from '../../app/runtime.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import type { BudgetLedger } from './budget.ts'
import { currentSkillRequest } from '../skills/service.ts'
import { draftScopeRepair } from '../skills/drafts.ts'
import { continueDomainTask, investigationHandoff, investigationScopeChange, supersededVerification } from './task-actions.ts'
import { materialSnapshot } from './materials.ts'
import { canRetry } from '../../core/stage.ts'
import { safeText, TEXT_REFERENCE_POLICY } from '../data-policy.ts'
import { currentDelegation, delegationForEvent, delegationGoal } from './delegation.ts'
import { skillTrialInput } from '../skills/trials.ts'
import { skillCheckInput } from '../skills/checks.ts'
import { validatedSkillJudgmentInput as skillJudgmentInput } from '../skills/evaluation.ts'
import type { TaskBinding } from './contracts.ts'
import { PROPOSAL_REPAIR_POLICY } from './proposal-recovery.ts'

function continuationInputBlocker(runtime: Runtime, repository: DomainRepository, binding: TaskBinding): string | undefined {
  try {
    // Isolated consumers/reviewers are bound to their exact request, not the
    // investigator's material digest. Reuse their original authorization gates.
    const snapshot = binding.role === 'skill_consumer'
      ? skillTrialInput(repository, runtime.machine.stateDir, binding.skillTrialRequestRevisionId ?? '', binding.mandateId).revision.inputSnapshot
      : binding.role === 'skill_checker'
        ? skillCheckInput(repository, runtime.machine.stateDir, binding.skillReviewRequestRevisionId ?? '', binding.mandateId).revision.inputSnapshot
        : binding.role === 'skill_judge'
          ? skillJudgmentInput(repository, runtime.machine.stateDir, binding.skillReviewRequestRevisionId ?? '', binding.mandateId).revision.inputSnapshot
          : materialSnapshot(repository, binding.caseId, binding.sourceIds)
    return binding.inputSnapshot !== snapshot ? '材料或固定任务输入已变化，需要定向复核，不能原样续跑。' : undefined
  } catch (error) {
    return '原任务输入或权限不可用：' + safeText(error instanceof Error ? error.message : '请核对固定请求和授权').slice(0, 800)
  }
}

/** Existing blocked worker reports are recovery checkpoints, not active execution. */
export function blockedTaskContinuations(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, caseId: string) {
  const tasks = [...new Map(repository.projections(caseId).map(task => [task.ticketId, task])).values()]
  return tasks.flatMap(task => {
    const ticket = runtime.store.tickets.get(task.ticketId), assignment = ticket?.assignments.at(-1)
    const report = assignment?.report
    if (!ticket || ticket.ended || !assignment || !report || !['waiting', 'blocked', 'failed'].includes(report.state)) return []
    const binding = repository.binding(task.ticketId, assignment.id)
    if (!binding || binding.role === 'skill_author' || binding.caseId !== caseId || !repository.mandate(binding.mandateId)?.active) return []
    const waiting = report.state === 'waiting' && binding.role === 'investigator' && !ticket.attention && !ticket.delivery
    if (!waiting && (report.state === 'waiting' || !canRetry(ticket))) return []
    if (investigationHandoff(repository, caseId, task.ticketId) || supersededVerification(repository, caseId, task.ticketId)) return []
    const calls = ledger.sessionCalls(binding.sessionId, ['reserved', 'dispatched', 'unknown'])
    if (runtime.sessions?.activity?.(binding.sessionId)?.running || calls.some(call => ['reserved', 'dispatched'].includes(call.state))) return []
    const scopeChange = investigationScopeChange(repository, binding)
    // An idle investigation can accept a new scope, but cannot retry an unchanged assignment.
    if (waiting && !scopeChange) return []
    const blocked = repository.readOnly() ? '当前为只读模式。' : runtime.store.settings().paused ? '处理开关已暂停。'
      : caseIsStopped(repository, caseId) ? '事项已停止。'
      : currentDelegation(repository, caseId)?.value.state === 'paused' ? '委托已暂停。'
        : calls.some(call => call.state === 'unknown' && !call.retryAuthorization) ? '请先在当前工作的“继续工作”中核对未知调用；本入口不会代替费用授权。'
          : scopeChange ? undefined : continuationInputBlocker(runtime, repository, binding)
    return [{ ticketId: ticket.id, title: ticket.title, ...(scopeChange ? { scopeChange } : {}), reason: safeText(report.summary).slice(0, 1200), blocked,
      expectedDigest: domainDigest([ticket.id, assignment!.id, report, scopeChange?.basis]) }]
  })
}

export function continueBlockedTask(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, raw: unknown, origin: 'user' | 'agent' = 'user') {
  const id = z.string().min(1).max(200)
  const input = z.object({ key: id, caseId: id, ticketId: id, expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), actor: id }).strict().parse(raw)
  return repository.toolWrite(input.caseId, 'blocked-task-continue:' + input.key, input, () => {
    const plan = blockedTaskContinuations(runtime, repository, ledger, input.caseId).find(item => item.ticketId === input.ticketId)
    if (!plan || plan.expectedDigest !== input.expectedDigest) throw new Error('任务或阻断记录已变化，请刷新；没有重复派发。')
    if (plan.blocked) throw new Error(plan.blocked)
    assertCaseRunning(repository, input.caseId)
    const ticket = runtime.store.tickets.get(input.ticketId)!, assignment = ticket.assignments.at(-1)!
    if (plan.scopeChange) {
      const binding = repository.binding(ticket.id, assignment.id)!, mandate = repository.mandate(binding.mandateId)!
      const exact = plan.scopeChange.revalidationRevisionId
      const request = requestWorkTask(repository, { key: 'scope-handoff-' + plan.scopeChange.basis, caseId: input.caseId,
        expectedRevision: plan.scopeChange.expectedRevision, actor: input.actor,
        ...(exact ? { revalidationRevisionId: exact, purpose: 'build_work_graph',
          note: '续接同一条结论的原定向复核。使用 tacit_proposal status/read 读取已保存草稿，核对当前范围、原文和提交目标。沿用未变化的草稿内容；完成当前任务所需核读，独立核验沿用原门禁。' }
          : { sourceIds: plan.scopeChange.sourceIds, purpose: 'investigation',
            note: ('续接原调查「' + ticket.title + '」。原任务：' + mandate.objective + '\n来源与材料已更新；使用本次服务端绑定的当前来源。旧Session与已提交候选保留，不继承旧核读回执，不重复导入材料。只核读新增或改变的业务依据，继续完成原目标；需修订旧知识/成果时，由协调者通过tacit_advance action=revalidate绑定确切目标，不能凭摘要重建。').slice(0, 6000) }) },
      { ticketId: ticket.id, matterId: binding.matterId, ...(exact ? { revalidationSourceIds: plan.scopeChange.sourceIds } : {}) })
      return repository.write({ key: 'scope-handoff-receipt:' + plan.scopeChange.basis, caseId: input.caseId,
        objectId: 'blocked-task-recovery-' + domainDigest(input.key), kind: 'delegation_message', expectedRevision: 0,
        inputSnapshot: plan.scopeChange.basis, actor: input.actor, origin, value: { schema: 'deeptacit.delegation-message.v1', role: 'assistant',
          action: 'task_handoff', ticketId: ticket.id, requestRevisionId: request.id,
          text: '已按当前授权材料衔接原调查。旧任务、成果和历史保留；新任务会读取新增依据，不再重复恢复旧来源绑定。' } })
    }
    const consumer = repository.binding(ticket.id, assignment.id)?.role === 'skill_consumer'
    const investigator = repository.binding(ticket.id, assignment.id)?.role === 'investigator'
    continueDomainTask(runtime, repository, input.caseId, input.ticketId,
      (origin === 'agent' ? 'DeepTacit 在原有效委托内按当前部署契约自主续接原受阻任务。' : '用户在 DeepTacit 继续原受阻任务。') + '先核对原错误与当前条件，从原 Session 的已保存输出/工具参数续接；已读材料和原生加载记录保留，不重跑调查、重建试用或伪造完成。若原阻断仍存在，报告确切原因和最小处理动作；条件已改变时只完成受影响提交并按原门禁报告。不得恢复未知费用请求、关闭安全校验、评分或批准发布。'
      + (consumer ? ' 请读取 tacit_skill_trial_context 的当前 submissionPolicy、submissionRecorded 和 submissionRecovery，作为部署校验版本的直接依据；若明确拒绝的引用格式已被当前校验支持且尚无结果，本次授权只重试保存原结果一次，不再等待用户重复确认工程修复。' : '')
      + (investigator ? ' 提交失败时先读取 tacit_proposal action=status。若 canCommit=true，将检查点的 revision 作为 expectedRevision 执行一次 commit；否则按确切错误核对原件并局部修正。不要重写整份成果，不重复导入或继承他人读取回执。' : ''))
    return repository.write({ key: 'blocked-task-receipt:' + input.key, caseId: input.caseId,
      objectId: 'blocked-task-recovery-' + domainDigest(input.key), kind: 'delegation_message', expectedRevision: 0,
      inputSnapshot: input.expectedDigest, actor: input.actor, origin, value: {
        schema: 'deeptacit.delegation-message.v1', role: 'assistant', ticketId: input.ticketId,
        text: '已提交原受阻任务的续接请求，从已有结果核对并继续。实际执行或仍未解除的原因见“当前工作”。' } })
  })
}

export function skillTaskRepairs(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, caseId: string) {
  const tasks = [...new Map(repository.projections(caseId).map(task => [task.ticketId, task])).values()]
  return tasks.flatMap(task => {
    const ticket = runtime.store.tickets.get(task.ticketId), assignment = ticket?.assignments.at(-1)
    const binding = assignment && repository.binding(task.ticketId, assignment.id)
    if (!ticket || ticket.ended || assignment?.report?.state !== 'blocked' || binding?.role !== 'skill_author'
      || !repository.mandate(binding.mandateId)?.active || binding.caseId !== caseId) return []
    const draft = repository.latest(caseId, 'skill-draft-' + domainDigest(binding.skillRequestRevisionId))
    const repair = draft && draftScopeRepair(repository, draft)
    if (!repair || draft!.actor !== binding.sessionId || (draft!.value as { requestRevisionId?: string }).requestRevisionId !== binding.skillRequestRevisionId) return []
    try {
      const input = currentSkillRequest(repository, binding.skillRequestRevisionId ?? '', binding.mandateId)
      if (binding.inputSnapshot !== materialSnapshot(repository, caseId, binding.sourceIds)) return []
      const candidate = repository.latest(caseId, 'skill-candidate-' + input.request.name)
      if ((candidate?.value as { requestRevisionId?: string } | undefined)?.requestRevisionId === input.revision.id) return []
    } catch { return [] }
    const calls = ledger.sessionCalls(binding.sessionId)
    const blocked = repository.readOnly() ? '当前为只读模式。' : runtime.store.settings().paused ? '处理开关已暂停，请先恢复。'
      : runtime.sessions?.activity?.(binding.sessionId)?.running || calls.some(call => ['reserved', 'dispatched'].includes(call.state)) ? '原任务正在执行，无需重复续跑。'
        : calls.some(call => call.state === 'unknown' && !call.retryAuthorization) ? '请先在当前工作的“继续工作”中核对未知调用；本入口不会代替费用授权。' : undefined
    return [{ ticketId: ticket.id, title: ticket.title, draftRevision: draft!.revision, draftRevisionId: draft!.id,
      code: repair.code, reason: repair.reason, blocked }]
  })
}

export function continueSkillRepair(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, raw: unknown, origin: 'user' | 'agent' = 'user') {
  const id = z.string().min(1).max(200)
  const input = z.object({ key: id, caseId: id, ticketId: id, draftRevisionId: id, actor: id }).strict().parse(raw)
  return repository.toolWrite(input.caseId, 'skill-repair-continue:' + input.key, input, () => {
    repository.assertWritable()
    const plan = skillTaskRepairs(runtime, repository, ledger, input.caseId).find(plan => plan.ticketId === input.ticketId)
    if (!plan || plan.draftRevisionId !== input.draftRevisionId) throw new Error('草稿或任务已变化，请刷新后检查；本次未重复派发。')
    if (plan.blocked) throw new Error(plan.blocked)
    continueDomainTask(runtime, repository, input.caseId, input.ticketId,
      (origin === 'agent' ? 'DeepTacit 在原有效委托内自主修复保存的共同范围并继续。' : '用户在 DeepTacit 点击修复草稿并继续。') + '先读取 tacit_skill_draft 的 scopeRepair 和当前 CAS；调用 tacit_skill_draft_repair_scope 仅修共同路由范围，再 tacit_skill_draft_commit。保留所有能力、逐规则原始范围、推断性质、证据及历史失败；从原草稿续接，不重编或另派作者，不代替独立核验或发布。')
    return repository.write({ key: 'skill-repair-receipt:' + input.key, caseId: input.caseId,
      objectId: 'skill-repair-recovery-' + domainDigest(input.key), kind: 'delegation_message', expectedRevision: 0,
      inputSnapshot: input.draftRevisionId, actor: input.actor, origin, value: {
        schema: 'deeptacit.delegation-message.v1', role: 'assistant', text: '已从保存的 Skill 草稿续接原作者：修复共同路由范围后提交，随后继续独立核验；已有能力、依据及历史保留。',
        ticketId: input.ticketId, draftRevisionId: input.draftRevisionId, recovery: 'routing-scope-conflict' } })
  })
}

export const DelegatedRecoveryCommand = z.object({ eventId: z.string().min(1).max(200),
  action: z.enum(['inspect', 'recover']), ticketId: z.string().min(1).max(200).optional(),
  repair: z.enum(['routing_scope', 'submission_policy', 'proposal_checkpoint', 'source_scope']).optional(),
}).strict()

/** Bounded, server-recognized repairs only. The original Engine owns resumption.
 * A repeated unchanged failure cannot consume unlimited model calls. */
export function recoverDelegatedTask(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, raw: unknown) {
  const input = DelegatedRecoveryCommand.parse(raw), context = delegationForEvent(repository, input.eventId)
  if (context.value.state !== 'active') throw new Error('委托已暂停')
  const caseId = context.event.caseId, history = repository.revisions(caseId), goal = delegationGoal(repository, caseId)!
  const withinGoal = (ticketId: string) => {
    const ticket = runtime.store.tickets.get(ticketId), event = ticket && repository.event(ticket.origin.triggerId)
    const revision = event && repository.objectRevision(caseId, event.objectId, event.revision)
    const binding = ticket?.assignments.at(-1) && repository.binding(ticketId, ticket.assignments.at(-1)!.id)
    return event?.caseId === caseId && !!revision && history.findIndex(item => item.id === revision.id) >= goal.index
      && !!binding && (binding.sourceIds ?? repository.mandate(binding.mandateId)?.sourceIds ?? [])
        .every(repository.sourceScope(context.value.mandateId))
  }
  const continuations = blockedTaskContinuations(runtime, repository, ledger, caseId)
  const plans = [
    ...continuations.filter(plan => plan.scopeChange).map(plan => ({ ...plan, repair: 'source_scope' as const, key: 'auto-scope-handoff-' + plan.scopeChange!.basis })),
    ...skillTaskRepairs(runtime, repository, ledger, caseId).filter(plan => withinGoal(plan.ticketId)).map(plan => ({ ...plan,
      repair: 'routing_scope' as const, key: 'auto-repair-' + domainDigest([plan.ticketId, plan.draftRevisionId, plan.code]) })),
    ...continuations.filter(plan => {
      const ticket = runtime.store.tickets.get(plan.ticketId)!, binding = repository.binding(ticket.id, ticket.assignments.at(-1)!.id)
      return withinGoal(ticket.id) && binding?.role === 'skill_consumer' && /敏感|提交.*校验|schema|submissionPolicy/i.test(plan.reason)
    }).map(plan => ({ ...plan, repair: 'submission_policy' as const,
      key: 'auto-repair-' + domainDigest([plan.ticketId, TEXT_REFERENCE_POLICY]) })),
    ...continuations.filter(plan => {
      const ticket = runtime.store.tickets.get(plan.ticketId)!, binding = repository.binding(ticket.id, ticket.assignments.at(-1)!.id)
      return !plan.scopeChange && withinGoal(ticket.id) && binding?.role === 'investigator'
        && /Object kind cannot change|scope differs|Structured work rules|成果引用|提交.*校验/.test(plan.reason)
    }).map(plan => ({ ...plan, repair: 'proposal_checkpoint' as const,
      key: 'auto-repair-' + domainDigest([plan.ticketId, PROPOSAL_REPAIR_POLICY]) })),
  ].map(plan => ({ ...plan, attempted: !!repository.latest(caseId,
    (plan.repair === 'routing_scope' ? 'skill-repair-recovery-' : 'blocked-task-recovery-') + domainDigest(plan.key)) }))
  if (input.action === 'inspect') return { plans, policy: TEXT_REFERENCE_POLICY, proposalPolicy: PROPOSAL_REPAIR_POLICY,
    notice: 'Only recognized repairs in this goal. One attempt per unchanged repair basis; retain failures, original Session and unknown-call consent. Other failures require diagnosis and targeted revision, not blind retry.' }
  const plan = plans.find(plan => plan.ticketId === input.ticketId && plan.repair === input.repair)
  if (!plan || plan.attempted) throw new Error('没有新的可执行修复；保留原失败，不重复续跑未变化的问题。')
  const command = { key: plan.key, caseId, ticketId: plan.ticketId, actor: 'delegation-coordinator' }
  return plan.repair === 'routing_scope'
    ? continueSkillRepair(runtime, repository, ledger, { ...command, draftRevisionId: plan.draftRevisionId }, 'agent')
    : continueBlockedTask(runtime, repository, ledger, { ...command, expectedDigest: plan.expectedDigest }, 'agent')
}
