import { caseIsStopped } from './case-control-state.ts'
/** Explicit human recovery on the existing ledger, immutable receipts and Engine/Effects. */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Runtime } from '../../app/runtime.ts'
import type { BudgetLedger, CallReservation } from './budget.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { currentDelegation, delegationGoal } from './delegation.ts'
import { continueDomainTask } from './task-actions.ts'
import { requireRole, storedSignature, HostSignatureSchema, type AccessPolicy } from './access.ts'
import { escape as e } from '../page.ts'
import { renderRecoveryOverview } from './model-recovery-view.ts'
import { coordinatorSessions } from './coordinator.ts'

const RecoveryCommand = z.object({ key: z.string().min(1).max(200), caseId: z.string().min(1).max(200),
  sessionId: z.string().min(1).max(200), expectedDigest: z.string().regex(/^[a-f0-9]{64}$/),
  confirmation: z.literal('retain-unknown-and-continue'), recoveryMode: z.enum(['once', 'transient-2']).optional(),
  actor: z.string().min(1).max(200), signature: HostSignatureSchema }).strict()
const isUnknown = (call: CallReservation) => call.state === 'unknown' && !call.retryAuthorization
function failureLabel(call: CallReservation): string {
  const detail = call.diagnostic as { transport?: { networkCode?: string; providerErrorCode?: string; stage?: string; httpStatus?: number } } | undefined
  const transport = detail?.transport
  if (transport?.providerErrorCode === 'context_length_exceeded') return '提供商返回上下文超限，用量未完整返回'
  if (transport?.stage === 'wire_validate') return '上游已结束响应，但输出结构未通过校验，结果与费用待核对'
  if (transport?.stage === 'sse_read') return '上游流式响应失败，未确认完整结果与费用'
  if (transport?.httpStatus && transport.httpStatus >= 500) return '模型服务返回 HTTP ' + transport.httpStatus + '，结果与费用待核对'
  if (transport?.networkCode === 'UND_ERR_CONNECT_TIMEOUT') return '建立模型连接时超时'
  if (transport?.networkCode === 'UND_ERR_HEADERS_TIMEOUT') return '等待模型响应头超时'
  if (transport?.stage === 'fetch_headers') return '收到响应前连接中断' + (transport.networkCode === 'ECONNRESET' ? '（连接被重置）' : '')
  return '未确认调用结果或费用'
}

/** No inferred consent, new loop or fabricated settlement. Only the existing Harness retry policy runs. */
export function authorizeTransientRecovery(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, callId: string): boolean {
  return runtime.store.atomic(() => {
    const call = ledger.call(callId)
    if (!call || caseIsStopped(repository, call.caseId) || !isUnknown(call) || repository.readOnly() || runtime.store.settings().paused || !transientFailure(call)) return false
    const delegation = currentDelegation(repository, call.caseId), goal = delegationGoal(repository, call.caseId)
    if (!delegation || delegation.value.state !== 'active' || !repository.mandate(delegation.value.mandateId)?.active || !goal) return false
    // A newer once-only recovery replaces, rather than silently revives, an older allowance.
    const receipt = repository.revisions(call.caseId).findLast(revision => revision.kind === 'delegation_message'
      && (revision.value as { action?: string; sessionId?: string }).action === 'model_recovery'
      && (revision.value as { sessionId?: string }).sessionId === call.sessionId)
    const grant = RecoveryAllowance.safeParse((receipt?.value as { recoveryAllowance?: unknown } | undefined)?.recoveryAllowance)
    if (!receipt || receipt.origin !== 'user' || !grant.success || grant.data.goalRevisionId !== goal.revision.id
      || grant.data.mandateId !== delegation.value.mandateId || grant.data.generation !== call.request?.generation
      || Date.parse(call.at) < Date.parse(receipt.at)) return false
    const calls = ledger.sessionCalls(call.sessionId)
    if (calls.some(item => isUnknown(item) && item.callId !== callId)
      || calls.filter(item => item.retryAuthorization?.grantRevisionId === receipt.id).length >= grant.data.maxRecoveries) return false
    if (!coordinatorSessions(runtime, call.caseId).includes(call.sessionId)) {
      const ticket = call.ticketId ? runtime.store.tickets.get(call.ticketId) : undefined, assignment = ticket?.assignments.at(-1)
      const binding = assignment && repository.binding(ticket!.id, assignment.id)
      if (!ticket || ticket.ended || !binding || binding.sessionId !== call.sessionId || binding.caseId !== call.caseId
        || binding.mandateId !== grant.data.taskMandateId || !repository.mandate(binding.mandateId)?.active
        || binding.inputSnapshot !== grant.data.inputSnapshot || ticket.id !== grant.data.ticketId
        || (binding.sourceIds ?? repository.mandate(binding.mandateId)!.sourceIds).some(sourceId => !repository.sourceAllowed(delegation.value.mandateId, sourceId))) return false
    } else if (grant.data.ticketId) return false
    ledger.authorizeUnknownRetry(callId, receipt.actor, '按用户在 DT 明确选择的原任务同类故障恢复授权续接；保留未知结果与费用。', receipt.id)
    return true
  })
}
const RecoveryAllowance = z.object({ schema: z.literal('deeptacit.transient-recovery.v1'), maxRecoveries: z.literal(2),
  goalRevisionId: z.string().min(1), mandateId: z.string().min(1), generation: z.string().min(1), ticketId: z.string().optional(),
  taskMandateId: z.string().min(1).optional(), inputSnapshot: z.string().min(1).optional() }).strict()
function transientFailure(call: CallReservation): boolean {
  const transport = (call.diagnostic as { transport?: { code?: string; firstAbortSource?: string; providerErrorCode?: string;
    httpStatus?: number; stage?: string; lastEventKind?: string; networkCode?: string } } | undefined)?.transport
  if (!transport || transport.firstAbortSource !== 'none') return false
  if (transport.providerErrorCode && !['server_error', 'overloaded_error', 'upstream_error'].includes(transport.providerErrorCode)) return false
  return transport.code === 'network_error' && ['fetch_headers', 'sse_read', 'json_read'].includes(transport.stage ?? '')
    && ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(transport.networkCode ?? '')
    || transport.code === 'stream_failed' && transport.stage === 'sse_read' && transport.lastEventKind === 'error'
    || transport.code === 'provider_http' && (transport.httpStatus ?? 0) >= 500 && (transport.httpStatus ?? 0) <= 599
}
export function modelRecoveryPlans(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, caseId: string) {
  const delegation = currentDelegation(repository, caseId)
  const tasks = [...new Map(repository.projections(caseId).map(task => [task.ticketId, task])).values()]
  const sessionIds = [...new Set(ledger.calls(caseId).filter(isUnknown).map(call => call.sessionId))]
  const coordinators = coordinatorSessions(runtime, caseId), isolated = coordinators.length > 1
  return sessionIds.flatMap(sessionId => {
    const allCalls = ledger.sessionCalls(sessionId)
    const main = coordinators.includes(sessionId)
    const task = tasks.find(task => task.sessionId === sessionId && !runtime.store.tickets.get(task.ticketId)?.ended
      && !['ended', 'completed'].includes(task.status))
    if (!main && !task) return [] // Closed work remains history, never silently reopened.
    const calls = allCalls.filter(call => isUnknown(call) && (!isolated || !main || call.caseId === caseId))
    const blocked = repository.readOnly() ? '当前为只读恢复模式。'
      : runtime.store.settings().paused ? '处理开关已暂停，请先在运行管理中恢复。'
      : !delegation || delegation.value.state !== 'active' || !repository.mandate(delegation.value.mandateId)?.active ? '当前委托没有有效的处理授权。'
      : calls.some(call => call.caseId !== caseId) ? '同一协调会话还有其他事项的未知调用，请先在对应事项处理。'
      : allCalls.some(call => call.sessionId === sessionId && ['reserved', 'dispatched'].includes(call.state))
        || runtime.sessions.activity(sessionId)?.running ? '该会话仍在执行，请等待当前请求结束。' : undefined
    const title = main ? '主 Agent · 继续本事项的任务衔接' : runtime.store.tickets.get(task!.ticketId)?.title ?? '原任务'
    const confirmedHistory = allCalls.filter(call => call.caseId === caseId && call.retryAuthorization).length
    const generation = isolated && sessionId === runtime.masterId ? undefined : calls.at(-1)?.request?.generation
    const projection = { caseId, sessionId, ticketId: task?.ticketId, delegationRevisionId: delegation?.revision.id,
      caseRevisionId: repository.latest(caseId, caseId)?.id, assignmentId: task?.assignmentId,
      calls: calls.map(call => ({ callId: call.callId, at: call.at, reason: failureLabel(call) })), confirmedHistory, generation, blocked }
    return [{ ...projection, title, digest: domainDigest(projection) }]
  })
}

/** Shared coordinator accounting is session scoped. Expose foreign blockers explicitly,
 * without borrowing another case's recovery grant or reviving its tasks. */
export function sharedCoordinatorRecoveryPlan(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, caseId: string) {
  if (coordinatorSessions(runtime, caseId).length > 1) return
  const delegation = currentDelegation(repository, caseId)
  if (!delegation || caseIsStopped(repository, caseId)) return
  const all = ledger.sessionCalls(runtime.masterId), calls = all.filter(isUnknown)
  if (!calls.some(call => call.caseId !== caseId)) return
  const blocked = repository.readOnly() ? '当前为只读恢复模式。'
    : runtime.store.settings().paused ? '处理开关已暂停，请先恢复。'
      : delegation.value.state !== 'active' || !repository.mandate(delegation.value.mandateId)?.active ? '当前委托没有有效授权。'
        : runtime.sessions.activity(runtime.masterId)?.running || all.some(call => ['reserved', 'dispatched'].includes(call.state)) ? '主 Agent 仍在执行，请等待本次请求结束。' : undefined
  const projection = { caseId, sessionId: runtime.masterId, delegationRevisionId: delegation.revision.id,
    calls: calls.map(call => ({ callId: call.callId, caseId: call.caseId, at: call.at, reason: failureLabel(call), generation: call.request?.generation })), blocked }
  return { ...projection, digest: domainDigest(projection) }
}

/** Separate explicit consent for the listed shared-session records; never an automatic allowance. */
export function recoverSharedCoordinator(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, raw: unknown, access: AccessPolicy) {
  requireRole(access, 'approver')
  const input = RecoveryCommand.omit({ sessionId: true, recoveryMode: true, confirmation: true }).extend({
    confirmation: z.literal('retain-shared-coordinator-unknown-and-continue') }).parse(raw)
  if (input.actor !== input.signature.principalLabel || input.signature.principalId !== access.principalId) throw new Error('恢复操作身份不匹配')
  repository.assertWritable()
  return repository.toolWrite(input.caseId, 'shared-coordinator-recovery:' + input.key, { ...input, signature: storedSignature(input.signature) }, () => {
    const plan = sharedCoordinatorRecoveryPlan(runtime, repository, ledger, input.caseId)
    if (!plan || plan.digest !== input.expectedDigest) throw new Error('共享主 Agent 的阻塞记录已变化，请刷新核对；本次没有续接。')
    if (plan.blocked) throw new Error(plan.blocked)
    const delegation = currentDelegation(repository, input.caseId)!
    const event = repository.revisions(input.caseId).slice().reverse().map(revision => repository.event('evt-' + domainDigest([revision.id, 'delegation.submitted'])))
      .find(event => event?.mandateId === delegation.value.mandateId)
    if (!event) throw new Error('未找到当前委托的原事件；没有授权重试。')
    for (const call of plan.calls) ledger.authorizeUnknownRetry(call.callId, input.actor, '用户在 DT 明确确认所列共享主 Agent 未知记录，保留原结果及费用；只续接当前事项一次，不恢复其他事项。')
    const receipt = repository.write({ key: 'shared-coordinator-recovery-receipt:' + input.key, caseId: input.caseId,
      objectId: 'shared-coordinator-recovery-' + domainDigest(input.key), kind: 'delegation_message', expectedRevision: 0,
      inputSnapshot: plan.digest, actor: input.actor, origin: 'user', value: { schema: 'deeptacit.delegation-message.v1', role: 'assistant',
        action: 'shared_coordinator_recovery', sessionId: runtime.masterId, calls: plan.calls, signature: storedSignature(input.signature),
        text: '已保留共享主 Agent 的 ' + plan.calls.length + ' 笔未知记录，并提交当前事项的续接。其他事项不因此恢复，已完成工作不重跑。实际执行见当前工作。' } })
    runtime.effects.enqueue('relay', 'shared-coordinator-recovery:' + receipt.id, { eventId: event.id, text:
      '用户已在 DT 明确确认共享主 Agent 的阻塞调用记录并允许续接当前事项一次。仅继续事项 ' + input.caseId + '，原委托事件 ' + event.id + '。先用 tacit_delegation view=actions 核对当前目标、已提交成果和 nextActions，从尚未完成步骤继续；不要重读全部历史或重跑已完成工作。不得恢复其他事项，尤其用户已停止的事项；不得扩大权限、预算或故障重试授权。恢复回执：' + receipt.id })
    return receipt
  })
}
function sharedCoordinatorRecoverySection(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, caseId: string, token: string, access: AccessPolicy): string {
  const plan = sharedCoordinatorRecoveryPlan(runtime, repository, ledger, caseId)
  if (!plan) return ''
  const hidden = (name: string, value: string) => '<input type="hidden" name="' + name + '" value="' + e(value) + '">'
  return '<section class="wb-task" data-shared-coordinator-recovery><h3>恢复当前事项的任务衔接</h3>'
    + '<p>共享主 Agent 有 ' + plan.calls.length + ' 笔未知调用阻塞了后续请求，包含当前事项之外的调用。已有成果保留；普通“继续”不能解除这项保护。</p>'
    + '<details><summary>核对阻塞来源与调用记录</summary><ul>' + plan.calls.map(call => '<li>'
      + e(call.caseId === 'feishu-inbox' ? '飞书消息接收' : repository.latest(call.caseId, call.caseId)?.kind === 'case'
        ? (repository.latest(call.caseId, call.caseId)!.value as { title?: string }).title ?? call.caseId : call.caseId)
      + ' · ' + e(call.reason) + '<br><small>' + e(call.callId) + ' · ' + e(call.at) + '</small></li>').join('') + '</ul></details>'
    + (plan.blocked ? '<p role="status">' + e(plan.blocked) + '</p>' : !access.roles.some(role => ['approver', 'admin'].includes(role)) ? '<p>需要有恢复授权权限的账号确认。</p>'
      : '<form method="post" action="/tacit/recovery/shared-coordinator">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('expectedDigest', plan.digest)
        + '<label class="wb-check"><input type="checkbox" required name="confirmation" value="retain-shared-coordinator-unknown-and-continue"><span>保留上列全部未知结果与费用记录，允许原主 Agent 继续当前事项一次并产生模型费用；不恢复其他事项，不授权后续故障自动续接。</span></label><button type="submit">授权并继续</button></form>') + '</section>'
}

export function recoverModelTask(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, raw: unknown, access: AccessPolicy) {
  requireRole(access, 'approver')
  const input = RecoveryCommand.parse(raw)
  if (input.actor !== input.signature.principalLabel || input.signature.principalId !== access.principalId) throw new Error('恢复操作身份不匹配')
  repository.assertWritable()
  // Browser peer/time changes on retransmission; durable human identity defines the same command.
  return repository.toolWrite(input.caseId, 'model-recovery:' + input.key, { ...input, signature: storedSignature(input.signature) }, () => {
    if (caseIsStopped(repository, input.caseId)) throw new Error('事项已停止；请使用“继续事项”。')
    const plan = modelRecoveryPlans(runtime, repository, ledger, input.caseId).find(plan => plan.sessionId === input.sessionId)
    if (!plan || plan.digest !== input.expectedDigest) throw new Error('调用或委托状态已变化，请刷新后重新核对；本次未续接')
    if (plan.blocked) throw new Error(plan.blocked)
    const delegation = currentDelegation(repository, input.caseId)!
    const goal = delegationGoal(repository, input.caseId)!
    if (input.recoveryMode === 'transient-2' && !plan.generation) throw new Error('当前调用缺少模型配置身份，不能授予后续自动恢复；请选择仅续接一次。')
    const ticket = plan.ticketId ? runtime.store.tickets.get(plan.ticketId) : undefined
    const binding = ticket?.assignments.slice().reverse().map(assignment => repository.binding(ticket.id, assignment.id)).find(Boolean)
    if (input.recoveryMode === 'transient-2' && plan.ticketId && !binding) throw new Error('当前任务缺少固定输入绑定，不能授予后续自动恢复。')
    // Re-enter the latest authorized event; do not recreate the investigation or rerun old results.
    const event = repository.revisions(input.caseId).slice().reverse().map(revision =>
      repository.event('evt-' + domainDigest([revision.id, 'delegation.submitted'])))
      .find(event => event?.mandateId === delegation.value.mandateId)
    if (!plan.ticketId && !event) throw new Error('未找到可续接的当前委托事件')
    for (const call of plan.calls) ledger.authorizeUnknownRetry(call.callId, input.actor, '用户在 DeepTacit 确认保留未知结果与费用，续接本事项的原工作。')
    if (plan.ticketId) continueDomainTask(runtime, repository, input.caseId, plan.ticketId, '用户已在 DeepTacit 确认保留本次未知调用并续接原任务；从保存结果继续，不重跑已完成工作。'
      + (binding?.role === 'skill_checker' ? '先读取tacit_skill_check_context的summary：progress.complete为true时交接资料已有成功送达，不从零重读payload。读取tacit_skill_check_draft的确切缺项，再用tacit_skill_check_target按section/id取该目标及关联依据身份；独立读取原件后分批保存判断。导航或交接覆盖不等于原件核验，不继承作者回执，不把未知改成支持。' : ''))
    const revision = repository.write({ key: 'model-recovery-receipt:' + input.key, caseId: input.caseId,
      objectId: 'model-recovery-' + domainDigest(input.key), kind: 'delegation_message', expectedRevision: 0,
      inputSnapshot: delegation.revision.id, actor: input.actor, origin: 'user', value: {
        schema: 'deeptacit.delegation-message.v1', role: 'assistant', text: '已保留 ' + plan.calls.length + ' 笔未知调用的结果与费用记录，并提交“' + plan.title + '”的续接请求。' +
          (input.recoveryMode === 'transient-2' ? '已按你的选择，允许本任务后续最多两次同类故障由 Harness 自动续接，逐笔保留未知结果与费用；其他任务、目标或模型配置不在授权范围内。' : '') +
          '已有成果保留，不重复提交调查。实际执行及等待原因见“当前工作”；提交恢复不等于任务已完成。',
        action: 'model_recovery', sessionId: input.sessionId, callIds: plan.calls.map(call => call.callId), signature: storedSignature(input.signature),
        ...(input.recoveryMode === 'transient-2' ? { recoveryAllowance: RecoveryAllowance.parse({ schema: 'deeptacit.transient-recovery.v1', maxRecoveries: 2,
          goalRevisionId: goal.revision.id, mandateId: delegation.value.mandateId, generation: plan.generation,
          ...(plan.ticketId ? { ticketId: plan.ticketId, taskMandateId: binding!.mandateId, inputSnapshot: binding!.inputSnapshot } : {}) }) } : {}) } })
    if (!plan.ticketId) runtime.effects.enqueue('relay', 'model-recovery:' + revision.id, { eventId: event!.id, text: JSON.stringify({
      kind: 'case_recovery', trigger_id: event!.id, text: '用户已在工作台授权续接事项 ' + input.caseId +
        '。先用 tacit_delegation view=actions 检查已保存的工作与确切下一步。仅剩运行中的任务时结束本轮，等待 Engine 投递结果。保留之前的读取、候选和核验，从未完成的步骤衔接。恢复回执：' + revision.id,
    }) })
    return revision
  })
}

/** Read-only grouping by the exact original Skill revision, never by display name. */
export function modelRecoveryGroups(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, caseId: string) {
  const groups = new Map<string, { id: string; candidateRevisionId?: string; title: string; version?: number;
    tasks: { purpose: string; plan: ReturnType<typeof modelRecoveryPlans>[number] }[] }>()
  for (const plan of modelRecoveryPlans(runtime, repository, ledger, caseId)) {
    const ticket = plan.ticketId ? runtime.store.tickets.get(plan.ticketId) : undefined
    const binding = ticket?.assignments.slice().reverse().map(a => repository.binding(ticket.id, a.id)).find(Boolean)
    const requestId = binding?.skillReviewRequestRevisionId ?? binding?.skillTrialRequestRevisionId ?? binding?.skillRequestRevisionId
    const request = requestId ? repository.revision(requestId) : undefined
    const candidateId = request?.caseId === caseId ? (request.value as { candidateRevisionId?: string }).candidateRevisionId : undefined
    const candidate = candidateId ? repository.revision(candidateId) : undefined
    const exact = candidate?.caseId === caseId && candidate.kind === 'skill_candidate' ? candidate : undefined
    const specId = exact && (exact.value as { specRevisionId?: string }).specRevisionId
    const spec = specId ? repository.revision(specId) : undefined
    const title = spec?.caseId === caseId ? (spec.value as { spec?: { title?: string } }).spec?.title : undefined
    const id = exact?.id ?? plan.sessionId
    const group = groups.get(id) ?? { id, ...(exact ? { candidateRevisionId: exact.id, version: exact.revision } : {}),
      title: title || (!plan.ticketId ? '继续当前事项' : plan.title), tasks: [] }
    const purpose = binding?.role === 'skill_checker' ? '核对规则和步骤的依据'
      : binding?.role === 'skill_consumer' ? '试用技能，检查能否交付成果'
        : binding?.role === 'skill_author' ? '编制技能' : !plan.ticketId ? '衔接尚未完成的工作' : plan.title
    group.tasks.push({ purpose, plan }); groups.set(id, group)
  }
  return [...groups.values()].map(group => ({ ...group,
    digest: domainDigest(group.tasks.map(task => [task.plan.sessionId, task.plan.digest])) }))
}

/** One explicit confirmation covers only the listed exact original Sessions. */
export function recoverModelGroup(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, raw: unknown, access: AccessPolicy) {
  requireRole(access, 'approver')
  const input = RecoveryCommand.omit({ sessionId: true }).extend({ groupId: z.string().min(1).max(200) }).parse(raw)
  if (input.actor !== input.signature.principalLabel || input.signature.principalId !== access.principalId) throw new Error('恢复操作身份不匹配')
  return repository.toolWrite(input.caseId, 'model-recovery-group:' + input.key, { ...input, signature: storedSignature(input.signature) }, () => {
    const group = modelRecoveryGroups(runtime, repository, ledger, input.caseId).find(group => group.id === input.groupId)
    if (!group || group.digest !== input.expectedDigest) throw new Error('待恢复工作已变化，请刷新；没有续接任何任务。')
    if (group.tasks.some(task => task.plan.blocked)) throw new Error('部分原任务当前不能恢复，请先处理所列原因；没有续接任何任务。')
    const receipts = group.tasks.map(({ plan }) => recoverModelTask(runtime, repository, ledger, {
      key: domainDigest([input.key, plan.sessionId]), caseId: input.caseId, sessionId: plan.sessionId,
      expectedDigest: plan.digest, confirmation: input.confirmation, recoveryMode: input.recoveryMode,
      actor: input.actor, signature: input.signature }, access))
    return repository.write({ key: 'model-recovery-group-receipt:' + input.key, caseId: input.caseId,
      objectId: 'model-recovery-group-' + domainDigest(input.key), kind: 'delegation_message', expectedRevision: 0,
      inputSnapshot: input.expectedDigest, actor: input.actor, origin: 'user', value: {
        schema: 'deeptacit.delegation-message.v1', role: 'assistant', action: 'model_recovery_group',
        text: '已为“' + group.title + '”提交 ' + receipts.length + ' 项原工作的恢复，保留未知结果与费用记录。实际执行进度见当前工作。',
        sessionIds: group.tasks.map(task => task.plan.sessionId), receiptRevisionIds: receipts.map(receipt => receipt.id), signature: storedSignature(input.signature) } })
  })
}

export function modelRecoverySection(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, caseId: string, token: string, access: AccessPolicy): string {
  const plans = modelRecoveryPlans(runtime, repository, ledger, caseId)
  const shared = sharedCoordinatorRecoverySection(runtime, repository, ledger, caseId, token, access)
  if (!plans.length && !shared) return ''
  const groups = modelRecoveryGroups(runtime, repository, ledger, caseId).filter(group => !shared || group.tasks.some(task => task.plan.sessionId !== runtime.masterId))
  // A group of one and its advanced action would submit the same recovery.
  const individual = new Set(groups.filter(group => group.tasks.length > 1).flatMap(group => group.tasks.map(task => task.plan.sessionId)))
  const hidden = (name: string, value: string) => '<input type="hidden" name="' + name + '" value="' + e(value) + '">'
  const advanced = plans.map(plan =>
    '<section class="wb-task"><h3>' + e(plan.title) + '</h3>' + (plan.confirmedHistory ? '<p>该会话历史已确认续接 ' + plan.confirmedHistory + ' 笔；下面是之后新增的未确认故障，之前的恢复已生效。</p>' : '') + '<ul>' + plan.calls.filter(call => ledger.call(call.callId)?.caseId === caseId).map(call =>
      '<li>' + e(new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(call.at))) + ' · ' + e(call.reason) + '<br><small>调用记录：' + e(call.callId) + '</small></li>').join('') + '</ul>' +
    (!individual.has(plan.sessionId) ? '' : plan.blocked ? '<p role="status">' + e(plan.blocked) + '</p>' : !access.roles.some(role => ['approver', 'admin'].includes(role)) ? '<p>当前账号只有浏览或操作权限，需要有恢复授权权限的账号确认。</p>' :
      '<form method="post" action="/tacit/recovery/continue">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('sessionId', plan.sessionId) + hidden('expectedDigest', plan.digest) +
      '<label>故障恢复方式<select name="recoveryMode"><option value="once" selected>仅续接这一次</option>' + (plan.generation ? '<option value="transient-2">本任务后续最多两次同类故障自动续接</option>' : '') + '</select></label>' +
      '<p class="muted">自动续接仅覆盖原事项、原会话及当前模型配置下的连接故障和上游服务错误。每笔未知结果与费用仍保留；上下文超限、权限问题、人工暂停及超出次数均停止并说明原因。</p>' +
      '<label class="wb-check"><input type="checkbox" required name="confirmation" value="retain-unknown-and-continue"><span>保留未知结果与费用记录，按上方所选范围允许新的收费调用。默认只续接一次；自动续接需要明确选择，不覆盖其他任务。</span></label><button type="submit">保留记录并继续此任务</button></form>') + '</section>').join('')
  return shared ? '<article id="model-recovery"><h2>继续工作</h2>' + shared + '</article>' + (groups.length ? renderRecoveryOverview(runtime, repository, caseId, token, access, groups, advanced).replace('id="model-recovery"', 'id="model-recovery-workers"') : '')
    : renderRecoveryOverview(runtime, repository, caseId, token, access, groups, advanced)
}
