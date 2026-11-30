import { enterpriseGrants, enterpriseSourceReadable } from './enterprise-grants.ts'
import { assertCaseRunning } from './case-control-state.ts'
import { localSourceStatus } from './local-sources.ts'
import { DEFAULT_CASE_TITLE, initializeCaseName } from './case-naming.ts'
/** A user mandate, not an execution controller. Follow-ups remain ordinary domain commands. */
import { z } from 'zod'
import type { Runtime } from '../../app/runtime.ts'
import type { DomainCommands } from './commands.ts'
import type { DomainRevision } from './contracts.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import type { BudgetLedger } from './budget.ts'
import { DEFAULT_BUDGET } from '../execution/types.ts'
import { materialSnapshot } from './materials.ts'
import { MASK, safeText } from '../data-policy.ts'
import { SkillRequestCommand, SkillTrialCommand } from '../skills/contracts.ts'
import { EVIDENCE_DELIVERY_POLICY } from '../skills/deliverables.ts'
import { SkillCheckCommand } from '../skills/checks.ts'
import { revisionChanges } from './impact.ts'
import { delegationSkillProgress } from './delegation-skill-progress.ts'
import { hasSimulatedGaps, type TrialGapHandling } from '../skills/gap-handling.ts'
import type { CaseScopeRepairReceipt } from './task-actions.ts'
import { activeReviewHandoffs, authorizedReviewNote, readyHandoffReviews, requestHandedOffReview, revalidationHandoff, reviewHandoffMandate, reviewHandoffTargets, unassignedHandoffReviews } from './revalidation-handoff.ts'

const id = z.string().min(1).max(200), text = z.string().trim().min(1).max(8000)
// Native textarea submissions use CRLF. Normalize transport syntax before
// credential inspection; a newline conversion is not evidence of a credential.
const submittedText = (max: number) => z.string().transform(value => value.replace(/\r\n?/g, '\n')).pipe(z.string().trim().max(max))
export const DelegationCommand = z.object({ key: id, caseId: z.string().max(200).default(''), expectedRevision: z.number().int().min(0),
  message: submittedText(8000).refine(value => value.length > 0, '请先写下希望解决的问题').refine(value => !value.includes(MASK) && safeText(value) === value, '对话中检测到可能的凭据或已遮蔽内容，请移除后再提交；凭据请通过服务端配置'),
  source: submittedText(4000).refine(value => !value.includes(MASK) && safeText(value) === value, '来源中检测到可能的凭据或已遮蔽内容，请移除后再提交；凭据请通过服务端配置')
    .refine(value => value.split('\n').every(line => !line.trim().match(/^feishu(?:-chat)?:/) || /^feishu(?:-chat)?:oc_[A-Za-z0-9_-]+:om_[A-Za-z0-9_-]+$/.test(line.trim())), '来源中包含不完整的飞书标识，无法定位实际消息。请移除示例占位符，也可以先只提交业务目标').default(''), observe: z.boolean().default(false), actor: id }).strict()
export const DelegationSchema = z.object({ schema: z.literal('deeptacit.delegation.v1'), objective: text, originalGoal: text.optional(), mandateId: id,
  observeInputs: z.array(z.string().max(4000)).max(100).optional(),
  sourceInputs: z.array(z.string().min(1).max(4000)).max(100), state: z.enum(['active', 'paused', 'completed']),
  actor: id, permissions: z.tuple([z.literal('investigate'), z.literal('author'), z.literal('check'), z.literal('trial')]) }).strict()
export type Delegation = z.infer<typeof DelegationSchema>
export const DelegationAction = z.object({ eventId: id, action: z.enum(['message', 'investigate', 'author', 'check', 'trial', 'revalidate']),
  message: z.string().trim().min(1).max(4000), source: z.string().max(4000).optional(), targetRevisionId: id.optional(),
  handoffRevisionId: id.optional(),
  skill: SkillRequestCommand.omit({ key: true, caseId: true, actor: true }).optional(),
  check: SkillCheckCommand.omit({ key: true, caseId: true, actor: true }).optional(),
  trial: SkillTrialCommand.omit({ key: true, caseId: true, actor: true }).optional(),
}).strict().superRefine((value, ctx) => {
  const expected = { message: undefined, investigate: 'source', author: 'skill', check: 'check', trial: 'trial', revalidate: 'targetRevisionId' }[value.action]
  for (const field of ['source', 'skill', 'check', 'trial', 'targetRevisionId'] as const) if ((field === expected) !== (value[field] !== undefined))
    ctx.addIssue({ code: 'custom', path: [field], message: 'Only the selected action payload is allowed' })
  if (value.handoffRevisionId && value.action !== 'revalidate') ctx.addIssue({ code: 'custom', path: ['handoffRevisionId'], message: 'Requires revalidation' })
})
/** Only explicit locators are inferred; ordinary material text never becomes authority. */
export function delegationSources(message: string, source = ''): string[] {
  const links = message.match(/https?:\/\/[^\s<>"'，。；）)]+/g) ?? []
  const messages = message.match(/feishu(?:-chat)?:oc_[A-Za-z0-9_-]+:om_[A-Za-z0-9_-]+/g) ?? []
  const quoted = [...message.matchAll(/[「“【`"']((?:业务数据\/|\.\/|\/Users\/)[^」”】`"'\r\n]+)[」”】`"']/g)].map(match => match[1]!)
  const unquoted = message.replace(/[「“【`"'](?:业务数据\/|\.\/|\/Users\/)[^」”】`"'\r\n]+[」”】`"']/g, ' ')
  const paths = [...unquoted.matchAll(/(?:^|[\s])((?:业务数据\/|\.\/|\/Users\/)[^\s，。；]+)/g)].map(match => match[1]!)
  return [...new Set([...source.split('\n').map(s => s.trim()).filter(Boolean), ...links, ...messages, ...quoted, ...paths])]
}
export function currentDelegation(repository: DomainRepository, caseId: string) {
  const item = repository.latest(caseId, 'delegation-' + caseId)
  return item?.kind === 'delegation' ? { revision: item, value: DelegationSchema.parse(item.value) } : undefined
}
/** Only a bare continuation preserves the goal boundary; corrections are never guessed to be continuations. */
export function isDelegationContinuation(message: string): boolean {
  return /^(?:请)?继续(?:原委托|原任务|此任务|该任务|任务|处理|执行|推进|工作)?[。！!\s]*$/.test(message.trim())
}
/** Rebuild from immutable history, including legacy delegations written before continuation handoffs existed. */
export function delegationGoal(repository: DomainRepository, caseId: string) {
  const revisions = repository.revisions(caseId), history = revisions.filter(item => item.kind === 'delegation')
  let start = history[0]
  for (let i = 1; i < history.length; i++) {
    const previous = DelegationSchema.parse(history[i - 1]!.value), value = DelegationSchema.parse(history[i]!.value)
    const sameInputs = JSON.stringify(value.sourceInputs) === JSON.stringify(previous.sourceInputs)
      && JSON.stringify(value.observeInputs ?? []) === JSON.stringify(previous.observeInputs ?? [])
    const stateOnly = value.mandateId === previous.mandateId && value.objective === previous.objective && sameInputs
    if (!stateOnly && !(isDelegationContinuation(value.objective) && sameInputs)) start = history[i]
  }
  return start ? { revision: start, value: DelegationSchema.parse(start.value), index: revisions.findIndex(item => item.id === start.id) } : undefined
}
/** Rebuildable delivery projection: a verified gap report is never a delivered Skill. */
export function delegationDelivery(repository: DomainRepository, caseId: string) {
  const delegation = currentDelegation(repository, caseId)
  const history = repository.revisions(caseId), goal = delegationGoal(repository, caseId)
  // The latest explicit Skill instruction wins; a short correction need not repeat the requested output.
  const instruction = history.filter(item => item.kind === 'delegation').map(item => DelegationSchema.parse(item.value).objective)
    .findLast(text => /\bskills?\b|技能|智能体能用/i.test(text)) ?? delegation?.value.objective ?? ''
  const requestedSkill = /\bskills?\b|技能|智能体能用/i.test(instruction) && !/不(?:需要|用|必)(?:生成|编制)?\s*(?:skills?|技能)/i.test(instruction)
  const revisions = [...new Map(history.map(item => [item.objectId, item])).values()]
  const candidates = revisions.filter(item => item.kind === 'skill_candidate' && (!goal || history.indexOf(item) >= goal.index)
    && !revisionChanges(repository, caseId, item.id).length)
  const checked = candidates.filter(candidate => revisions.some(item => item.kind === 'skill_check' &&
    (item.value as { candidateRevisionId?: string; status?: string }).candidateRevisionId === candidate.id &&
    (item.value as { bundleDigest?: string }).bundleDigest === (candidate.value as { bundleDigest?: string }).bundleDigest &&
    (item.value as { status?: string }).status === 'supported'))
  const needsEvidenceCount = candidates.filter(candidate => revisions.some(item => item.kind === 'skill_check'
    && (item.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id
    && (item.value as { bundleDigest?: string }).bundleDigest === (candidate.value as { bundleDigest?: string }).bundleDigest
    && (item.value as { status?: string }).status === 'needs_evidence')).length
  const tried = checked.filter(candidate => revisions.some(item => item.kind === 'skill_trial' &&
    (item.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id &&
    (item.value as { bundleDigest?: string }).bundleDigest === (candidate.value as { bundleDigest?: string }).bundleDigest &&
    (item.value as { mode?: string }).mode === 'loaded' && (item.value as { modelTransport?: string }).modelTransport === 'network' &&
    !hasSimulatedGaps((item.value as { gapHandling?: TrialGapHandling }).gapHandling) &&
    !Object.values((item.value as { programChecks?: Record<string, boolean> }).programChecks ?? {}).includes(false)))
  const stage = !requestedSkill ? 'not_requested' : !candidates.length ? 'discovery' : !checked.length ? 'check' : !tried.length ? 'trial' : 'review'
  return { requestedSkill, stage, candidateCount: candidates.length, checkedCount: checked.length, needsEvidenceCount, triedCount: tried.length,
    pending: requestedSkill && stage !== 'review', notice: '缺口报告核验通过只证明报告准确；候选、独立核验、试用、人工批准分别记录。不得将文件存在或子任务结束当作原委托完成。' }
}
export function submitDelegation(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, raw: unknown, options: { preservePause?: boolean } = {}) {
  const input = DelegationCommand.parse(raw), caseId = input.caseId || 'work-' + domainDigest(['delegation', input.actor, input.key])
  return repository.toolWrite(caseId, 'delegation-submit:' + input.key, input, () => {
    assertCaseRunning(repository, caseId)
    const current = repository.latest(caseId, caseId), prior = currentDelegation(repository, caseId)
    if ((current?.revision ?? 0) !== input.expectedRevision || input.caseId && !current) throw new Error('事项版本已变化，请刷新对话后继续')
    const oldMandate = repository.mandate((current?.value as { mandateId?: string })?.mandateId ?? '')
    if (oldMandate && !oldMandate.active) throw new Error('事项授权已撤销，不能通过对话隐式恢复')
    const budgetId = oldMandate?.budgetId ?? 'budget-case-' + domainDigest(caseId)
    if (!ledger.get(budgetId)) ledger.configure({ id: budgetId, caseId, mode: 'meter-only', maxCalls: DEFAULT_BUDGET.maxCalls,
      maxInputTokens: DEFAULT_BUDGET.maxTokens, maxOutputTokens: DEFAULT_BUDGET.maxTokens, maxTotalTokens: DEFAULT_BUDGET.maxTokens })
    const mandateId = 'delegation-mandate-' + domainDigest([caseId, input.key])
    const enterprise = enterpriseGrants(repository, caseId).filter(grant => grant.value.active).map(grant => grant.value.rootId)
    const sourceIds = [...new Set([...(oldMandate?.sourceIds ?? []).filter(id => enterpriseSourceReadable(repository, caseId, id)), ...enterprise])]
    repository.authorize({ id: mandateId, caseId, objective: input.message, sourceIds, ...(!sourceIds.length ? { coordinationOnly: true as const } : {}),
      operations: ['read', 'propose', 'verify'], budgetId, actor: input.actor, active: true })
    const observationInputs = input.observe ? delegationSources(input.message, input.source) : []
    if (observationInputs.some(source => !/^feishu(?:-chat)?:oc_[A-Za-z0-9_-]+:om_[A-Za-z0-9_-]+$/.test(source)) || input.observe && !observationInputs.length)
      throw new Error('持续观察需要明确的已授权飞书消息标识；其他来源仍可一次性读取')
    const value: Delegation = { schema: 'deeptacit.delegation.v1', objective: input.message,
      originalGoal: prior && isDelegationContinuation(input.message) ? delegationGoal(repository, caseId)!.value.objective : input.message, mandateId,
      sourceInputs: [...new Set([...(prior?.value.sourceInputs ?? []), ...delegationSources(input.message, input.source)])],
      observeInputs: [...new Set([...(prior?.value.observeInputs ?? []), ...observationInputs])],
      state: options.preservePause && prior?.value.state === 'paused' ? 'paused' : 'active', actor: input.actor, permissions: ['investigate', 'author', 'check', 'trial'] }
    DelegationSchema.parse(value)
    const delegation = repository.write({ key: 'delegation-grant:' + input.key, caseId, objectId: 'delegation-' + caseId, kind: 'delegation',
      expectedRevision: prior?.revision.revision ?? 0, inputSnapshot: materialSnapshot(repository, caseId), actor: input.actor, origin: 'user', value })
    repository.write({ key: 'delegation-case:' + input.key, caseId, objectId: caseId, kind: 'case', expectedRevision: input.expectedRevision,
      inputSnapshot: materialSnapshot(repository, caseId), actor: input.actor, origin: 'user',
      value: { ...(current?.value as object ?? {}), title: (current?.value as { title?: string })?.title ?? DEFAULT_CASE_TITLE,
        objective: value.originalGoal !== input.message ? (value.originalGoal!.slice(0, 4000) + '\n当前补充：' + input.message.slice(0, 3900)) : input.message,
        scope: (current?.value as { scope?: string })?.scope ?? '仅本委托明确提供的来源；辅助用途；生产操作和正式发布另行批准。',
        mandateId, delegationRevisionId: delegation.id } })
    if (!current) initializeCaseName(repository, caseId, input.actor)
    return repository.write({ key: 'delegation-message:' + input.key, caseId, objectId: 'message-' + domainDigest([caseId, input.key]), kind: 'delegation_message',
      expectedRevision: 0, inputSnapshot: delegation.id, actor: input.actor, origin: 'user',
      value: { schema: 'deeptacit.delegation-message.v1', role: 'user', text: input.message, sources: delegationSources(input.message, input.source) },
      ...(value.state === 'active' ? { event: { kind: 'delegation.submitted' as const, mandateId, source: 'user' as const, actor: input.actor, summary: input.message.slice(0, 2000) } } : {}) })
  })
}
export function setDelegationState(repository: DomainRepository, raw: unknown) {
  const input = z.object({ key: id, caseId: id, expectedRevision: z.number().int().positive(), state: z.enum(['active', 'paused']), actor: id }).strict().parse(raw)
  if (input.state === 'active') assertCaseRunning(repository, input.caseId)
  return repository.toolWrite(input.caseId, 'delegation-state:' + input.key, input, () => {
    const current = currentDelegation(repository, input.caseId)
    if (!current || current.revision.revision !== input.expectedRevision) throw new Error('委托版本已变化，请刷新')
    return repository.write({ key: 'delegation-state-write:' + input.key, caseId: input.caseId, objectId: current.revision.objectId, kind: 'delegation',
      expectedRevision: input.expectedRevision, inputSnapshot: current.revision.inputSnapshot, actor: input.actor, origin: 'user', value: { ...current.value, state: input.state },
      ...(input.state === 'active' ? { event: { kind: 'delegation.submitted' as const, mandateId: current.value.mandateId, source: 'user' as const,
        actor: input.actor, summary: '继续本委托，从已保存结果衔接；不重跑已完成任务，不恢复未知费用调用。' } } : {}) })
  })
}

export function handoffDelegatedRevalidation(repository: DomainRepository, raw: unknown) {
  const input = z.object({ caseId: id, digest: z.string().regex(/^[a-f0-9]{64}$/), actor: id }).strict().parse(raw)
  const { caseId, digest, actor } = input
  return repository.toolWrite(caseId, 'revalidation-handoff:' + digest, input, () => {
    assertCaseRunning(repository, caseId)
    const current = currentDelegation(repository, caseId)
    const mandateId = (repository.latest(caseId, caseId)?.value as { mandateId?: string } | undefined)?.mandateId
    const mandate = mandateId && repository.mandate(mandateId)
    if (current?.value.state !== 'active' || !mandate || !mandate.active || !mandate.sourceIds.length
      || !repository.mandate(current.value.mandateId)?.active || repository.store.settings().paused)
      throw new Error('当前事项无法交给主 Agent 复核，请检查委托、授权和运行状态。')
    const goal = delegationGoal(repository, caseId)!
    const authorized = activeReviewHandoffs(repository, repository.revisions(caseId), goal.index).flatMap(item => item.targets)
    const targets = unassignedHandoffReviews(revalidationHandoff(repository, caseId), authorized)
    if (!targets.length || domainDigest([goal.revision.id, mandate.id, targets]) !== digest)
      throw new Error('受影响范围已变化，请刷新清单后重新确认。')
    const message = '请复核当前受影响的业务结果（' + targets.length + ' 项）。先核读变化原文，按确切修订安排复核。只有缺少事实或授权时再问我。'
    const receipt = repository.write({ key: 'revalidation-handoff-message:' + digest, caseId, objectId: 'review-handoff-' + digest,
      kind: 'delegation_message', expectedRevision: 0, inputSnapshot: current.revision.id, actor, origin: 'user',
      value: { schema: 'deeptacit.delegation-message.v1', role: 'user', text: message, sources: [], action: 'revalidation_handoff', targets },
      event: { kind: 'delegation.submitted', mandateId: mandate.id, source: 'user', actor, summary: message } })
    repository.queueReviewDispatch(caseId)
    return receipt
  })
}

export function delegationForEvent(repository: DomainRepository, eventId: string, continuationHandoff = false) {
  const event = repository.event(eventId), mandate = event && repository.mandate(event.mandateId)
  const current = event && currentDelegation(repository, event.caseId)
  const caseMandate = event && repository.mandate((repository.latest(event.caseId, event.caseId)?.value as { mandateId?: string })?.mandateId ?? '')
  if (!event || !mandate?.active || !current || !caseMandate?.active || !repository.mandate(current.value.mandateId)?.active) throw new Error('没有有效的业务委托')
  // Events predating a subsequent user correction must not advance a new goal.
  const revisions = repository.revisions(event.caseId), eventRevision = repository.objectRevision(event.caseId, event.objectId, event.revision)
  const boundary = continuationHandoff ? delegationGoal(repository, event.caseId)!.revision : current.revision
  if (!eventRevision || revisions.findIndex(item => item.id === eventRevision.id) < revisions.findIndex(item => item.id === boundary.id)) throw new Error('委托已更新，请从最新委托事件继续')
  return { event, mandate, ...current }
}
type RoutingReceipt = { delegationRevisionId: string; triggerId: string; role: string; status: 'accepted' | 'blocked'; code: string; reason: string; ticketId?: string; basis?: string }
export const delegationRoutingBasis = (runtime: Runtime, triggerId: string) => domainDigest([runtime.store.settings().paused, runtime.engine?.candidate?.(triggerId)?.evalId ?? null, !!runtime.store.triggers.get(triggerId)])
/** Diagnostic work records only. They grant no permissions and never authorize a model retry. */
export function delegationRoutingBlockers(repository: DomainRepository, caseId: string): RoutingReceipt[] {
  const current = currentDelegation(repository, caseId)
  const caseValue = repository.latest(caseId, caseId)?.value as { caseScopeRepair?: CaseScopeRepairReceipt } | undefined
  const repairedRequest = caseValue?.caseScopeRepair?.blockedRequestRevisionId
  const repairedTrigger = repairedRequest && 'evt-' + domainDigest([repairedRequest, 'investigation.requested'])
  const routes = repository.revisions(caseId).filter(item => item.kind === 'delegation_message')
    .flatMap(item => {
      const routing = (item.value as { routing?: RoutingReceipt }).routing
      return routing && current && routing.delegationRevisionId === current.revision.id ? [routing] : []
    })
  const accepted = new Set(routes.filter(item => item.status === 'accepted' && item.ticketId && repository.store.tickets.get(item.ticketId))
    .map(item => JSON.stringify([item.triggerId, item.role])))
  return [...new Map(routes.filter(item => {
    if (item.status !== 'blocked' || accepted.has(JSON.stringify([item.triggerId, item.role]))) return false
    if (item.triggerId === repairedTrigger && item.code === 'authorization' && item.role === 'investigator') return false
    const event = repository.event(item.triggerId)
    // Historical routing failures belong to their pinned revision, not every
    // later output in the same matter. Keep the receipt; show current blockers.
    return !event || !['candidate.submitted', 'verification.submitted'].includes(event.kind)
      || repository.latest(caseId, event.objectId)?.revision === event.revision
  }).map(item => [JSON.stringify([item.triggerId, item.role]), item])).values()]
}
/** Persist an exact routing receipt with Engine success, or a bounded diagnostic after rollback on rejection. */
export function withDelegationRoute<T>(repository: DomainRepository, input: { triggerId: string; decision: string; role: string }, operation: () => T, basis?: string): T {
  const event = repository.event(input.triggerId), current = event && currentDelegation(repository, event.caseId)
  const record = (status: RoutingReceipt['status'], code: string, reason: string, ticketId?: string) => {
    if (!current || input.decision === 'ignore' || repository.readOnly()) return
    const routing: RoutingReceipt = { delegationRevisionId: current.revision.id, triggerId: input.triggerId, role: input.role, status, code, reason,
      ...(ticketId ? { ticketId } : {}), ...(basis ? { basis } : {}) }
    const key = 'delegation-route-' + domainDigest(routing)
    repository.write({ key, caseId: event!.caseId, objectId: key, kind: 'delegation_message', expectedRevision: 0,
      inputSnapshot: current.revision.id, actor: 'delegation-coordinator', origin: 'agent',
      value: { schema: 'deeptacit.delegation-message.v1', role: 'assistant', action: 'routing', text: reason, routing } })
  }
  try {
    return repository.store.atomic(() => {
      const result = operation()
      // Engine can return unavailable (for example after a policy change) without
      // throwing. Only a real accepted/reopened/attached ticket proves dispatch.
      const outcome = result as { kind?: string; id?: string; ticketId?: string; reason?: { code?: string }[] } | undefined
      const ticketId = input.decision === 'attach' ? outcome?.id
        : outcome && ['accept', 'reopen'].includes(outcome.kind ?? '') ? outcome.ticketId : undefined
      if (ticketId && repository.store.tickets.get(ticketId))
        record('accepted', 'accepted', '已衔接下一项工作，保留原候选和材料范围。', ticketId)
      else {
        const reassessing = outcome?.kind === 'unavailable' && outcome.reason?.some(item => item.code === 'policyChanged')
        record('blocked', reassessing ? 'engine_policy_changed' : 'engine_not_accepted', reassessing
          ? 'Engine 因策略变化未接纳，已交回原事件重新评估；从当前评估继续，不创建替代请求。'
          : 'Engine 未确认接纳，未取得真实任务；保留原请求并检查确切决定，不宣称任务已启动。')
      }
      return result
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const [code, reason] = message.includes('委托已更新') ? ['delegation_changed', '目标或范围已有更正，旧事件不能直接派发。请按当前委托承接相关成果；无需重新提交材料。']
      : /暂停/.test(message) ? ['paused', '委托已暂停，未派发新任务。已有成果保留。']
        : /stale|superseded|changed/.test(message) ? ['stale_input', '候选或材料版本已变化，需先核对受影响依据，再衔接核验。']
          : /revoked|authorization|authorized|mandate|scope|有效的业务委托/.test(message) ? ['authorization', '当前来源权限或任务范围不符合要求，未派发任务。请检查授权与来源范围。']
            : ['routing_failed', '下一项任务派发失败，已有成果保留。请查看工作记录中的失败原因，处理后继续。']
    record('blocked', code!, reason!)
    throw error
  }
}
export function delegationContext(repository: DomainRepository, eventId: string) {
  const context = delegationForEvent(repository, eventId, true), caseId = context.event.caseId
  const history = repository.revisions(caseId), goal = delegationGoal(repository, caseId)
  const latest = [...new Map(history.map(item => [item.objectId, item])).values()]
  const candidates = latest.filter(item => item.kind === 'skill_candidate' && (!goal || history.indexOf(item) >= goal.index)).slice(-20)
  // A newly authorized trial can intentionally pin an older Skill as its
  // baseline. Keep its routing identity visible even when that candidate
  // predates the present goal; no trial output or evaluator data is exposed.
  const requestedWork = latest.filter(item => ['skill_request', 'skill_check_request', 'skill_trial_request'].includes(item.kind)
    && (!goal || history.indexOf(item) >= goal.index)).slice(-40).map(item => {
    const [kind, role] = item.kind === 'skill_request' ? ['skill.requested', 'skill_author']
      : item.kind === 'skill_check_request' ? ['skill.check_requested', 'skill_checker'] : ['skill.trial_requested', 'skill_consumer']
    const triggerId = 'evt-' + domainDigest([item.id, kind])
    // Legacy receipts could say accepted for an unavailable Engine decision.
    // Project real Engine identity; preserve the erroneous receipt as history.
    const ticketId = repository.skillRequestTicket(caseId, item.id)?.id
    return { requestRevisionId: item.id, triggerId, role, routing: ticketId ? 'accepted' : 'not_accepted',
      ...(ticketId ? { ticketId } : {}) }
  })
  const { sourceIds, ...authorization } = context.mandate
  return { ...context, mandate: { ...authorization, sourceCount: sourceIds.length,
    ...(sourceIds.length <= 30 ? { sourceIds } : { sourceIdsOmitted: true }) },
    actionEventId: repository.store.db.prepare("SELECT id FROM tacit_domain_event WHERE case_id=? AND json_extract(value,'$.kind')='delegation.submitted' ORDER BY rowid DESC LIMIT 1").get(caseId)?.id,
    delivery: delegationDelivery(repository, caseId), goal, requestedWork,
    localSources: context.value.sourceInputs.flatMap(input => {
      const status = localSourceStatus(repository, caseId, input); return status ? [status] : []
    }),
    skillProgress: delegationSkillProgress(repository, caseId, candidates, history),
    routingBlockers: delegationRoutingBlockers(repository, caseId), conversation: latest.filter(item => item.kind === 'delegation_message').slice(-12),
    knowledge: latest.filter(item => item.kind === 'knowledge').slice(-100).map(({ id, objectId, value }) => ({ id, objectId,
      title: (value as { title?: string }).title, statement: (value as { statement?: string }).statement?.slice(0, 800) })),
    skillRequests: latest.filter(item => item.kind === 'skill_request').slice(-20).map(({ id, objectId, revision, value }) => ({ id, objectId, revision,
      name: (value as { name?: string }).name, objective: (value as { objective?: string }).objective,
      lineageId: (value as { lineageId?: string }).lineageId, pilot: (value as { pilot?: string }).pilot })),
    skillCandidates: latest.filter(item => item.kind === 'skill_candidate').slice(-20).map(({ id, digest, value }) => {
      const item = value as { requestRevisionId: string; specRevisionId: string; blockers: string[] }
      return { id, digest, requestRevisionId: item.requestRevisionId, specRevisionId: item.specRevisionId, blockers: item.blockers }
    }),
    notice: '先调查授权材料，自主衔接编制、独立核验与隔离试用；不要将对话计划当业务证据。正式发布仍需人工批准。' }
}
/** Routing needs identities and unfinished work, not repeated historical prose. */
export function delegationOverview(repository: DomainRepository, eventId: string) {
  const context = delegationContext(repository, eventId)
  return { schema: 'deeptacit.delegation-overview.v1', event: context.event, actionEventId: context.actionEventId,
    delegation: { revisionId: context.revision.id, state: context.value.state, sourceInputs: context.value.sourceInputs, permissions: context.value.permissions },
    goal: context.goal ? { revisionId: context.goal.revision.id, objective: context.goal.value.objective } : undefined,
    mandate: context.mandate, delivery: context.delivery, requestedWork: context.requestedWork, routingBlockers: context.routingBlockers,
    localSources: context.localSources,
    skillProgress: context.skillProgress.map(item => ({ candidateRevisionId: item.candidateRevisionId, expectedDigest: item.expectedDigest,
      current: item.current, checkRevisionId: item.checkRevisionId, untriedRestrictedCapabilityKeys: item.untriedRestrictedCapabilityKeys,
      evidenceFollowups: item.evidenceFollowups,
      trials: item.trials.map(trial => ({ requestRevisionId: trial.requestRevisionId, triggerId: trial.triggerId, routing: trial.routing,
        mode: trial.mode, status: trial.status, resultRevisionId: trial.resultRevisionId, repairReview: trial.repairReview })) })),
    knowledge: context.knowledge.map(({ id, title }) => ({ id, title })),
    skillRequests: context.skillRequests.map(({ id, name, lineageId }) => ({ id, name, lineageId })),
    notice: 'Routing overview only. Process existing not_accepted requests using their triggerId; do not recreate them. Use tacit_delegation view=details for full current conversation and exact details. Use tacit_event for the request itself; this overview is not business evidence.' }
}
export async function advanceDelegation(commands: DomainCommands, repository: DomainRepository, raw: unknown, signal: AbortSignal) {
  const input = DelegationAction.parse(raw), context = delegationForEvent(repository, input.eventId)
  if (context.value.state !== 'active') throw new Error('委托已暂停，不再派发新工作；在途记录保留')
  const caseId = context.event.caseId, actor = 'delegation-coordinator'
  const caseRevision = repository.latest(caseId, caseId)!, info = caseRevision.value as { title: string; objective: string; scope: string; caseScopeRepair?: CaseScopeRepairReceipt }
  const repair = info.caseScopeRepair
  const repairedRequest = input.action === 'revalidate' && repair && repair.targetRevisionId === input.targetRevisionId ? repair.blockedRequestRevisionId : undefined
  // Ignore model-chosen keys: the exact action and dependencies identify a single durable command.
  const key = 'auto-' + domainDigest([context.revision.id, input.action, input.source, input.skill ? { ...input.skill, expectedRevision: undefined } : undefined, input.check, input.trial, input.targetRevisionId,
    input.action === 'message' ? input.message : undefined, ...(repairedRequest ? [repairedRequest] : [])])
  const priorMessage = repository.latest(caseId, 'message-' + key)
  if (priorMessage) return { replayed: true, messageRevisionId: priorMessage.id }
  let handoffReceipt: DomainRevision | undefined
  if (input.handoffRevisionId) {
    const currentHistory = repository.revisions(caseId).slice(delegationGoal(repository, caseId)!.index)
    const receipt = currentHistory.find(item => item.id === input.handoffRevisionId)
    const authorized = reviewHandoffTargets(receipt)
    if (!receipt || !reviewHandoffMandate(repository, receipt) || !authorized
      || !readyHandoffReviews(revalidationHandoff(repository, caseId), authorized).some(item => item.revisionId === input.targetRevisionId))
      throw new Error('该复核已派发、范围已变化，或有同一成果的复核正在进行。请读取最新复核进度。')
    handoffReceipt = receipt
  }
  let result: unknown
  if (input.action === 'investigate') {
    if (!input.source || !context.value.sourceInputs.includes(input.source)) throw new Error('来源未在用户委托中授权，请先提出具体授权问题')
    const source = /^https?:/i.test(input.source) && !/^https:\/\/(www\.)?bilibili\.com\/video\//i.test(input.source) ? 'link:' + input.source : input.source
    result = await commands.investigate({ key, caseId, title: info.title, objective: info.objective, scope: info.scope, directory: source,
      actor, expectedRevision: caseRevision.revision }, signal, { materialUpdate: true, allowFile: true, admit: () => {
        if (delegationForEvent(repository, input.eventId).revision.id !== context.revision.id || currentDelegation(repository, caseId)?.value.state !== 'active')
          throw new Error('委托在材料准备期间已变化；保留原件，停止新的派单')
      } })
  } else if (input.action === 'revalidate') {
    const request = (approvalId?: string) => commands.requestWorkTask({ key, caseId, actor, expectedRevision: caseRevision.revision, purpose: 'build_work_graph',
      revalidationRevisionId: input.targetRevisionId, note: authorizedReviewNote }, approvalId)
    result = handoffReceipt ? requestHandedOffReview(repository, handoffReceipt, request) : request()
    if (!result) throw new Error('复核所需的材料或预算已超出原交办授权，请核对权限。')
  } else if (input.action === 'author') {
    if (!input.skill) throw new Error('缺少编制输入')
    result = commands.requestSkill({ ...input.skill, deliveryPolicy: input.skill!.deliveryPolicy ?? EVIDENCE_DELIVERY_POLICY, key, caseId, actor }, 'agent')
  } else if (input.action === 'check') {
    if (!input.check) throw new Error('缺少待核验修订')
    result = commands.requestSkillCheck({ ...input.check, key, caseId, actor }, 'agent')
  } else if (input.action === 'trial') {
    if (!input.trial) throw new Error('缺少隔离试用输入')
    result = commands.requestSkillTrial({ ...input.trial, key, caseId, actor }, 'agent')
  }
  // An actual domain receipt precedes the displayed action. Never claim a dispatch that failed.
  const message = repository.toolWrite(caseId, 'auto-message:' + key, { key, text: input.message }, () => repository.write({ key: 'auto-message-write:' + key,
    caseId, objectId: 'message-' + key, kind: 'delegation_message', expectedRevision: 0, inputSnapshot: context.revision.id, actor, origin: 'agent',
    value: { schema: 'deeptacit.delegation-message.v1', role: 'assistant', text: safeText(input.message), action: input.action,
      ...(input.handoffRevisionId ? { internal: true } : {}),
      ...(result && typeof result === 'object' && 'id' in result ? { resultRevisionId: result.id } : {}) } }))
  return { result, messageRevisionId: message.id }
}
