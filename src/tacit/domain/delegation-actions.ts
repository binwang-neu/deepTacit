import type { Runtime } from '../../app/runtime.ts'
import { revalidationItems } from './revalidation.ts'
import { revalidationRequest, reviewableRevalidationCandidate } from './revalidation-context.ts'
import { investigationHandoff, investigationScopeChange } from './task-actions.ts'
/** Read-only next-action projection. Engine/Harness still own dispatch and recovery. */
import { domainDigest, type DomainRepository } from './repository.ts'
import { currentDelegation, delegationForEvent, delegationGoal, delegationRoutingBlockers, delegationRoutingBasis } from './delegation.ts'
import { localSourceStatus } from './local-sources.ts'

export function delegationActions(repository: DomainRepository, eventId: string, runtime?: Runtime) {
  const context = delegationForEvent(repository, eventId, true), caseId = context.event.caseId
  const history = repository.revisions(caseId), goal = delegationGoal(repository, caseId)!
  const latest = [...new Map(history.map(item => [item.objectId, item])).values()]
  const current = latest.filter(item => history.indexOf(item) >= goal.index)
  const actionEventId = repository.store.db.prepare("SELECT id FROM tacit_domain_event WHERE case_id=? AND json_extract(value,'$.kind')='delegation.submitted' ORDER BY rowid DESC LIMIT 1").get(caseId)?.id as string | undefined
  const requests = current.filter(item => ['skill_request', 'skill_check_request', 'skill_trial_request', 'skill_judgment_request'].includes(item.kind))
  const routeFailures = new Map(delegationRoutingBlockers(repository, caseId).map(item => [item.triggerId, item]))
  const retryableRoute = (failure: { code: string; basis?: string }, triggerId: string) => failure.code === 'engine_policy_changed' || !!runtime && !runtime.store.settings().paused && !!runtime.store.triggers.get(triggerId) && ['paused', 'routing_failed', 'engine_not_accepted'].includes(failure.code) && failure.basis !== delegationRoutingBasis(runtime, triggerId)
  const nextActions: { tool: string; arguments: Record<string, unknown>; reason: string }[] = []
  const blockedWork: { requestRevisionId: string; triggerId: string; code: string; reason: string }[] = []
  const waitingFor: { requestRevisionId: string; ticketId?: string; state: string; relatedRequestRevisionId?: string }[] = []
  for (const request of requests.slice().reverse()) {
    const [kind, role, resultKind] = request.kind === 'skill_request' ? ['skill.requested', 'skill_author', 'skill_candidate']
      : request.kind === 'skill_check_request' ? ['skill.check_requested', 'skill_checker', 'skill_check']
        : request.kind === 'skill_trial_request' ? ['skill.trial_requested', 'skill_consumer', 'skill_trial']
          : ['skill.judgment_requested', 'skill_judge', 'skill_judgment']
    const triggerId = 'evt-' + domainDigest([request.id, kind])
    // A saved result completes this request even if a historical route receipt is absent.
    if (history.some(item => item.kind === resultKind && (item.value as { requestRevisionId?: string }).requestRevisionId === request.id)) continue
    const existing = repository.skillRequestTicket(caseId, request.id)
    const value = request.value as { candidateRevisionId?: string; bundleDigest?: string }
    const equivalent = !existing && ['skill_check_request', 'skill_judgment_request'].includes(request.kind)
      ? history.find(item => item.id !== request.id && item.kind === request.kind
        && !!value.candidateRevisionId && (item.value as typeof value).candidateRevisionId === value.candidateRevisionId
        && (item.value as typeof value).bundleDigest === value.bundleDigest && repository.skillRequestTicket(caseId, item.id)) : undefined
    if (equivalent) {
      // Keep both requests/history. A duplicate operator/coordinator request must not
      // create a new paid verifier to evade an existing failed/unknown exact review.
      waitingFor.push({ requestRevisionId: request.id, relatedRequestRevisionId: equivalent.id,
        ticketId: repository.skillRequestTicket(caseId, equivalent.id)!.id, state: 'existing_equivalent_review_use_original_result_or_recovery' })
    } else if (!existing && routeFailures.has(triggerId) && !retryableRoute(routeFailures.get(triggerId)!, triggerId)) {
      const failure = routeFailures.get(triggerId)!
      blockedWork.push({ requestRevisionId: request.id, triggerId, code: failure.code, reason: failure.reason })
    } else if (!existing) nextActions.push({ tool: 'tacit_route', arguments: { triggerId, decision: 'accept', role,
      title: '执行已保存的' + ({ skill_author: 'Skill 编制', skill_checker: '独立核验', skill_consumer: '隔离试用', skill_judge: '独立评判' }[role!] ?? '任务'),
      reason: '承接已有确切请求；权限、版本及独立性由服务端复核' }, reason: '已有请求尚未接纳；直接路由，不重复创建或全量调查。' })
    else {
      const ticket = existing
      const assignment = ticket?.assignments.at(-1)
      waitingFor.push({ requestRevisionId: request.id, ticketId: ticket?.id,
        state: ticket?.ended ? 'closed_without_result' : assignment?.report?.state === 'failed' ? 'failed_requires_original_task_recovery'
          : assignment?.state ?? 'accepted' })
    }
  }
  for (const candidate of current.filter(item => item.kind === 'skill_candidate').slice().reverse()) {
    const value = candidate.value as { bundleDigest?: string; requestRevisionId?: string }
    if (!value.bundleDigest || !value.requestRevisionId || !actionEventId) continue
    // Reuse exact prior reviews, including failed/unknown ones. Never replace them to get a pass.
    if (history.some(item => item.kind === 'skill_check_request'
      && (item.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id)) continue
    nextActions.unshift({ tool: 'tacit_advance', arguments: { eventId: actionEventId, action: 'check',
      message: '新 Skill 已保存，正在衔接确切版本的独立核验。', check: { candidateRevisionId: candidate.id, expectedDigest: candidate.digest } },
      reason: '确切候选尚未请求独立核验；创建后用返回事件的 tacit_route 接纳。' })
  }
  for (const candidate of history.filter(item => item.kind === 'candidate' && history.indexOf(item) >= goal.index)) {
    if (repository.latest(caseId, candidate.objectId)?.id !== candidate.id && !reviewableRevalidationCandidate(repository, candidate)
      || history.some(item => item.kind === 'verification' && (item.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id)) continue
    const triggerId = 'evt-' + domainDigest([candidate.id, 'candidate.submitted'])
    if (!repository.event(triggerId)) continue
    const existing = repository.store.tickets.list().find(ticket => ticket.origin.triggerId === triggerId)
    if (existing) {
      waitingFor.push({ requestRevisionId: candidate.id, ticketId: existing.id, state: existing.ended ? 'closed_without_result' : existing.assignments.at(-1)?.state ?? 'accepted' })
      continue
    }
    const failure = routeFailures.get(triggerId)
    if (failure && !retryableRoute(failure, triggerId)) { blockedWork.push({ requestRevisionId: candidate.id, triggerId, code: failure.code, reason: failure.reason }); continue }
    nextActions.push({ tool: 'tacit_route', arguments: { triggerId, decision: 'accept', role: 'verifier', title: '独立核验最新业务成果', reason: '确切业务候选已保存，按原范围独立核读并提交核验；不重新调查。' }, reason: '业务候选尚未独立核验；直接接纳已保存的确切事件。' })
  }
  // A material update can arrive after all earlier investigations finished. Route
  // the ingest event itself with the newly acquired roots, independent of stalled tickets.
  const delegationStart = history.findIndex(item => item.id === context.revision.id)
  const update = history.slice(delegationStart).findLast(item => item.kind === 'case' &&
    repository.event('evt-' + domainDigest([item.id, 'material.changed']))?.source === 'material')
  if (update) {
    const triggerId = 'evt-' + domainDigest([update.id, 'material.changed'])
    const failure = routeFailures.get(triggerId)
    const intake = update.value as { changedSourceIds?: string[]; mandateId?: string }
    const activeGrant = (repository.latest(caseId, caseId)?.value as { mandateId?: string })?.mandateId
    let incoming = intake.changedSourceIds
    if (!incoming && intake.mandateId) {
      // Earlier ingests stored the grant but not the per-import list. Recover its
      // live roots which never entered an investigator's exact material scope.
      const bound = new Set<string>()
      for (const row of repository.store.db.prepare("SELECT value FROM tacit_task_binding WHERE case_id=? AND json_extract(value,'$.role')='investigator'").all(caseId)) {
        const binding = JSON.parse(String(row.value)) as import('./contracts.ts').TaskBinding
        for (const id of binding.sourceIds ?? repository.mandate(binding.mandateId)?.sourceIds ?? []) bound.add(id)
      }
      incoming = repository.mandate(intake.mandateId)?.sourceIds.filter(id => !bound.has(id))
    }
    const sourceIds = incoming?.filter(id => {
      const material = repository.latest(caseId, id)
      return activeGrant && material?.kind === 'material' && !(material.value as { supersededBy?: string[] }).supersededBy?.length && repository.sourceAllowed(activeGrant, id)
    })
    if (sourceIds?.length && !repository.store.triggers.disposition(triggerId)?.decisionId &&
      !repository.store.tickets.list().some(ticket => ticket.origin.triggerId === triggerId) && (!failure || retryableRoute(failure, triggerId))) {
      nextActions.unshift({ tool: 'tacit_route', arguments: { triggerId, decision: 'accept', role: 'investigator', sourceIds,
        title: '核读新收材料', reason: '逐份核读新收的正文与附件，使用批量读取及原图工具，报告实际覆盖及受影响的判断。' },
        reason: '新收材料已保存，等待交给调查任务核读。' })
    }
  }
  const tasks = [...new Map(repository.projections(caseId).map(item => [item.ticketId, item])).values()]
  const stalled = tasks.filter(task => {
    const ticket = repository.store.tickets.get(task.ticketId), assignment = ticket?.assignments.at(-1)
    return ticket && !ticket.ended && assignment?.report && ['blocked', 'failed', 'waiting'].includes(assignment.report.state)
      && !investigationHandoff(repository, caseId, ticket.id)
  })
  for (const task of stalled) {
    const ticket = repository.store.tickets.get(task.ticketId)!, binding = repository.binding(ticket.id, ticket.assignments.at(-1)!.id)
    if (binding && investigationScopeChange(repository, binding) && actionEventId) nextActions.unshift({ tool: 'tacit_task_recovery',
      arguments: { eventId: actionEventId, action: 'recover', ticketId: ticket.id, repair: 'source_scope' },
      reason: '新增或变化材料尚未进入原调查绑定。使用当前授权材料衔接，保留旧Session，不再原样恢复旧范围。' })
  }
  // Supply the missing executable handoff rather than asking an unbound worker
  // to read arbitrary revisions. Start from exact objects it reports as blocked.
  const mentioned = new Set(stalled.flatMap(task => repository.store.tickets.get(task.ticketId)!.assignments.at(-1)!.report!.summary.match(/rev-[a-f0-9]{64}/g) ?? []))
  const targets = revalidationItems(repository, caseId).filter(item => mentioned.has(item.revisionId) && ['knowledge', 'artifact'].includes(item.kind))
  for (const target of targets) {
    const request = history.findLast(item => revalidationRequest(repository, item)?.id === target.revisionId)
    const triggerId = request && 'evt-' + domainDigest([request.id, 'investigation.requested'])
    const existing = triggerId && repository.store.tickets.list().find(ticket => ticket.origin.triggerId === triggerId)
    if (existing) continue
    if (request && triggerId) nextActions.push({ tool: 'tacit_route', arguments: { triggerId, decision: 'accept', role: 'investigator',
      title: '定向复核：' + (target.title ?? target.objectId).slice(0, 100), reason: '读取已保存的确切目标和当前授权材料，修订原对象。' }, reason: '确切复核请求已保存，尚未派发。' })
    else if (actionEventId) nextActions.push({ tool: 'tacit_advance', arguments: { eventId: actionEventId, action: 'revalidate', targetRevisionId: target.revisionId,
      message: '已定位原对象，正在衔接确切目标和变化材料的定向复核。' }, reason: '原工作者未绑定此确切复核目标；创建正式交接，不让它凭摘要重建。' })
  }
  return { schema: 'deeptacit.delegation-actions.v1', caseId, actionEventId,
    delegationRevisionId: currentDelegation(repository, caseId)!.revision.id, state: context.value.state,
    goal: { revisionId: goal.revision.id, objective: goal.value.objective.slice(0, 1000), objectiveOmitted: goal.value.objective.length > 1000 },
    authorization: { mandateId: context.mandate.id, sourceCount: context.mandate.sourceIds.length, permissions: context.value.permissions },
    sourceInputs: context.value.sourceInputs,
    conversationSources: context.value.sourceInputs.filter(input => input.startsWith('feishu-chat:')).map(input => {
      const chatId = input.split(':')[1], source = latest.findLast(item => item.kind === 'material' && !(item.value as { historical?: boolean }).historical && (item.value as { paths?: string[] }).paths?.includes('feishu-chat://' + chatId))
      const value = source?.value as { coverage?: string; warnings?: string[] } | undefined
      return { sourceInput: input, materialRevisionId: source?.id, coverage: value?.coverage ?? 'not_acquired', warnings: value?.warnings ?? [],
        next: !source ? 'Use tacit_advance action=investigate with this exact authorized source and actionEventId.' : value?.coverage === 'permission_required' ? 'Keep this specific permission gap; continue unrelated local work. Reacquire after the administrator resolves the stated scope.' : 'Read the acquired immutable index and actual message originals before business judgments.' }
    }),
    localSources: context.value.sourceInputs.flatMap(input => {
      const status = localSourceStatus(repository, caseId, input); return status ? [status] : []
    }),
    nextActions: context.value.state === 'active' ? nextActions.slice(0, 6) : [],
    remainingActions: context.value.state === 'active' ? Math.max(0, nextActions.length - 6) : 0,
    waitingFor: waitingFor.slice(0, 8), waitingCount: waitingFor.length,
    blockedWork: blockedWork.slice(0, 6), blockedCount: blockedWork.length,
    notice: 'Routing hints only, not business evidence or retry authorization. Eligible localSources use tacit_advance action=investigate with actionEventId and the exact selected source when its materials have not been acquired. Current source eligibility supersedes a historical scope refusal; do not request the same directory consent again or search task-recovery entries instead of acquiring authorized material. Acquisition still checks actual reading and parsing; report a new concrete failure without repeating it unchanged. Execute the available action before reading more history. Requery after a mutation or a new result, not to poll an unchanged worker. If only waitingFor remains, end this turn and let the existing Engine deliver its result. blockedWork preserves a failed exact route; do not repeat it unchanged or let it stop unrelated nextActions/workers. Inspect its exact failure and repair the affected scope/version before another attempt. Failed/unknown work uses its original recovery entry; do not create a replacement. Use summary for qualification/trial decisions and details only for a specific unresolved question. Every command rechecks current authority, scope and version.' }
}
