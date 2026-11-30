import { caseMaterialScopeRepair, investigationHandoff, supersededVerification } from './task-actions.ts'
import { caseControlStatus } from './case-control.ts'
import { skillTaskRepairs, blockedTaskContinuations } from './skill-recovery.ts'
import { currentDelegation, delegationDelivery, delegationRoutingBlockers, delegationGoal } from './delegation.ts'
import { observations, observationCapability } from './observations.ts'
import type { ProviderReadiness } from './provider-readiness.ts'
/** Read-only workbench projection. It neither schedules work nor changes accounting. */
import type { Runtime } from '../../app/runtime.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import type { BudgetLedger } from './budget.ts'
import { caseOutcomes } from './outcomes.ts'
import { caseQuestions } from './questions.ts'
import type { WorkbenchState } from './workbench-view.ts'
import { revalidationItems } from './revalidation.ts'
import { handedOffReviews, revalidationHandoff } from './revalidation-handoff.ts'
import { workbenchActivities } from './workbench-activity.ts'
import { coordinatorSessions } from './coordinator.ts'
import { reviewDispatchIssue } from './review-dispatch.ts'
export function workbenchState(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, caseId: string, configured: boolean, providerReadiness?: ProviderReadiness, canOperate = true): WorkbenchState {
  const revisions = repository.revisions(caseId), latest = new Map(revisions.map(revision => [revision.objectId, revision]))
  const tasks = [...new Map(repository.projections(caseId).map(task => [task.ticketId, task])).values()]
    .filter(task => !investigationHandoff(repository, caseId, task.ticketId) && (['pending', 'running'].includes(task.status) || !supersededVerification(repository, caseId, task.ticketId)))
  const calls = ledger.calls(caseId), outcomes = caseOutcomes(repository, caseId), questions = caseQuestions(repository, caseId)
  const revalidation = revalidationItems(repository, caseId)
  const budgets = ledger.forCase(caseId), budget = budgets.find(item => item.id === calls.at(-1)?.budgetId) ?? budgets.at(-1)
  const latestCalls = [...new Map(calls.map(call => [call.sessionId, call])).values()]
  // An ended ticket's calls remain accounting history, not a failure of newer tasks.
  const openSessions = new Set(tasks.filter(task => !runtime.store.tickets.get(task.ticketId)?.ended && !['ended', 'completed'].includes(task.status)).map(task => task.sessionId))
  const coordinators = coordinatorSessions(runtime, caseId)
  const sharedCalls = coordinators.length === 1 ? ledger.sessionCalls(coordinators[0]!, ['unknown']).filter(call => call.caseId !== caseId && call.state === 'unknown' && !call.retryAuthorization) : []
  const recoveryCalls = [...calls, ...sharedCalls]
  const unresolved = recoveryCalls.filter(call => call.state === 'unknown' && !call.retryAuthorization)
  const unknown = recoveryCalls.filter(call => call.state === 'unknown')
  const recoveryTasks = [...new Set(unresolved.map(call => call.sessionId))].filter(sessionId =>
    (coordinators.includes(sessionId) || openSessions.has(sessionId)) && !calls.some(call => call.sessionId === sessionId && ['reserved', 'dispatched'].includes(call.state)))
    .slice(0, 64).map(sessionId => ({ sessionId, title: coordinators.includes(sessionId) ? '主 Agent'
      : runtime.store.tickets.get(tasks.find(task => task.sessionId === sessionId)!.ticketId)?.title.slice(0, 160) ?? '原任务' }))
  const isTerminal = (call: typeof calls[number]) => !!(call.completionStatus ||
    (call.diagnostic as { transport?: { terminalObserved?: boolean; lastEventKind?: string } })?.transport?.terminalObserved &&
    ['incomplete', 'failed'].includes((call.diagnostic as { transport: { lastEventKind: string } }).transport.lastEventKind))
  const terminal = latestCalls.reverse().find(call => openSessions.has(call.sessionId) && !call.retryAuthorization && isTerminal(call))
  const detail = terminal?.diagnostic as { terminal?: { reason?: string } } | undefined
  const goal = delegationGoal(repository, caseId), indices = new Map(revisions.map((item, i) => [item.id, i]))
  const handedOff = goal ? new Set(handedOffReviews(revisions, goal.index).map(target => domainDigest(target))) : new Set<string>()
  const pendingReviewHandoffs = handedOff.size
    ? revalidationHandoff(repository, caseId, revalidation).targets.filter(target => handedOff.has(domainDigest(target))).length : 0
  const activities = workbenchActivities(runtime, repository, caseId, tasks, calls).map(item => {
    const ticket = item.ticketId && runtime.store.tickets.get(item.ticketId), event = ticket && ticket.origin && repository.event(ticket.origin.triggerId)
    const revision = event && repository.objectRevision(event.caseId, event.objectId, event.revision)
    return { ...item, ...(goal && revision ? { currentGoal: (indices.get(revision.id) ?? -1) >= goal.index } : {}) }
  })
  const lastActivityAt = [...activities.flatMap(item => item.at ? [item.at] : []), ...calls.map(call => call.settledAt ?? call.at)].sort().at(-1)
  const firstUnfinished = activities.findIndex(item => item.state !== 'completed')
  const recentCompletedCount = firstUnfinished < 0 ? activities.length : firstUnfinished
  // Pending calls keep their original recovery gates. They must not describe a
  // later, successfully submitted task as another connection interruption.
  const lastPendingCallAt = unresolved.filter(call => recoveryTasks.some(task => task.sessionId === call.sessionId))
    .map(call => call.at).sort().at(-1)
  const completedAfterInterruption = lastPendingCallAt ? activities.filter(item => item.state === 'completed'
    && item.at && Date.parse(item.at) > Date.parse(lastPendingCallAt)).length : 0
  const completionStatus = terminal?.completionStatus ?? (terminal ? 'incomplete' as const : undefined)
  const modelIssue = completionStatus ? { status: completionStatus, reason: detail?.terminal?.reason ?? 'unknown', billingKnown: terminal?.state === 'settled' } : undefined
  const delegation = currentDelegation(repository, caseId)
  const routingBlockers = delegationRoutingBlockers(repository, caseId)
  const activeCoordinator = coordinators[0]
  const coordinator = activeCoordinator ? runtime.sessions?.activity?.(activeCoordinator) : undefined
  const interrupted = !coordinator?.running && coordinator?.phase === 'ended' &&
    ['interrupted', 'aborted', 'error', 'blocked'].includes(coordinator.endReason ?? '') &&
    coordinator.inputEventIds?.some(eventId => repository.event(eventId)?.caseId === caseId)
  const coordinatorSessionId = coordinators.find(id => unresolved.some(call => call.sessionId === id))
  const routingBlocker = sharedCalls.length && delegation ? { code: 'shared_coordinator_unknown', reason: '共享主 Agent 有 ' + sharedCalls.length + ' 笔其他来源的调用结果与费用待核对，阻塞了任务衔接。可在当前工作的“继续工作”中核对记录并授权。' } : routingBlockers[0] ?? (interrupted ? { code: 'session_interrupted',
    reason: '主 Agent 已中断，本轮没有继续执行。消息及已有成果已保存；点击继续可重新核对当前状态，衔接未完成步骤。' } : undefined)
  const caseScopeRepairCount = routingBlockers.some(item => item.code === 'authorization') ? caseMaterialScopeRepair(repository, caseId)?.restored.length : undefined
  const skillRepairs = skillTaskRepairs(runtime, repository, ledger, caseId)
  const taskContinuations = blockedTaskContinuations(runtime, repository, ledger, caseId)
  const caseControl = caseControlStatus(runtime, repository, ledger, caseId, calls)
  const mandateId = (latest.get(caseId)?.value as { mandateId?: string } | undefined)?.mandateId
  const mandate = mandateId && repository.mandate(mandateId)
  const revalidationBlockedReason = repository.readOnly() ? '当前为只读模式，无法提交复核。'
    : !canOperate ? '提交复核需要操作员权限。'
      : caseControl.phase === 'stopping' ? '事项正在停止。'
        : caseControl.phase === 'stopped' ? '事项已停止，请先在首页点击“继续事项”。'
          : !mandate || !mandate.active || !mandate.sourceIds.length ? '当前材料授权不可用，请先检查信息源授权。' : undefined
  const state = { caseControl, skillRepairs, taskContinuations, ...(delegation ? { delegation: { state: delegation.value.state, delivery: delegationDelivery(repository, caseId), hasReply: revisions.some(item => item.kind === 'delegation_message' && item.origin === 'agent') } } : {}),
    ...(routingBlocker ? { routingBlocker: { code: routingBlocker.code, reason: routingBlocker.code === 'authorization' && caseScopeRepairCount
      ? '旧版局部任务覆盖了事项的材料范围，' + caseScopeRepairCount + ' 份仍有原授权的材料可恢复。' : routingBlocker.reason } } : {}),
    caseScopeRepairCount,
    modelIssue, providerReadiness, paused: runtime.store.settings().paused, readOnly: repository.readOnly(), configured,
    materials: [...latest.values()].filter(revision => revision.kind === 'material' && !(revision.value as { historical?: boolean }).historical).length,
    activeCalls: calls.filter(call => ['reserved', 'dispatched'].includes(call.state)).length,
    activities, recentCompletedCount, completedAfterInterruption, lastActivityAt,
    lastResultAt: revisions.findLast(item => ['candidate', 'verification', 'publication', 'review', 'knowledge_lifecycle', 'skill_candidate', 'skill_check', 'skill_trial', 'skill_judgment'].includes(item.kind))?.at,
    callHistory: { unknownCount: unknown.length, authorizedUnknownCount: unknown.filter(call => call.retryAuthorization).length, recoveryTasks,
      terminalCount: calls.filter(call => call.state !== 'unknown' && isTerminal(call) && !openSessions.has(call.sessionId)).length,
      ...(coordinatorSessionId ? { coordinatorSessionId } : {}) },
    hasSkills: revisions.some(revision => revision.kind === 'skill_candidate'),
    tasks: tasks.filter(task => ['pending', 'running'].includes(task.status)).length, runningTasks: activities.filter(task => task.state === 'running').length, failed: activities[0]?.state === 'failed' || tasks.some(task => task.status === 'failed' && openSessions.has(task.sessionId)),
    unresolvedUnknown: unresolved.some(call => openSessions.has(call.sessionId)),
    results: outcomes.items.length, questions: questions.filter(question => question.status !== 'answer_supplied').length,
    published: outcomes.items.filter(item => item.publication.current).length,
    needsRevalidation: revalidation.length > 0, revalidationCount: revalidation.length,
    pendingReviewHandoffs,
    reviewDispatchIssue: pendingReviewHandoffs ? reviewDispatchIssue(repository, caseId) : undefined,
    revalidationInProgress: revalidation.filter(item => ['queued', 'running'].includes(item.status)).length,
    revalidationVerifying: revalidation.filter(item => item.status === 'verifying').length,
    revalidationBlockedReason,
    revalidationWaiting: revalidation.filter(item => ['waiting', 'failed'].includes(item.status)).length, budgetMode: budget?.mode }
  const { activities: _activities, ...contentState } = state
  const sourceConnections = observations(repository, caseId).filter(item => item.value.state === 'active').map(item => [item.revision.id, observationCapability(runtime, item.value.chatId)])
  // The browser already receives live status in the polling response. Fetch
  // the rendered conversation and results only when their durable content changes.
  const contentRevision = domainDigest({ revisions: [...latest.values()].map(item => item.id),
    outcomes: outcomes.digest, sourceConnections, readOnly: state.readOnly, canOperate,
    revalidation: revalidation.map(item => [item.revisionId, item.resultRevisionId, item.reasons, item.paths, item.retry]) })
  return { ...state, contentRevision, revision: domainDigest({ state: contentState, tasks, calls: recoveryCalls.map(call => [call.callId, call.state, call.settledAt, call.retryAuthorization]),
    sourceConnections,
    outcomes: outcomes.digest, revalidation, questions: questions.map(question => [question.question.id, question.status, question.answer?.id]),
    conversationRevisions: [...latest.values()].filter(revision => ['delegation', 'delegation_message', 'source_observation', 'source_observation_review'].includes(revision.kind)).map(revision => revision.id),
    nameRevision: latest.get('case-title')?.id,
    materialRevisions: [...latest.values()].filter(revision => revision.kind === 'material').map(revision => revision.id) }) }
}
