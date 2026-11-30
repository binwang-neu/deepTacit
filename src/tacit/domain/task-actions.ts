import { reviewableRevalidationCandidate } from './revalidation-context.ts'
import { assertCaseRunning } from './case-control-state.ts'
/** Explicit operator continuation delegates lifecycle and Session recovery to the original Engine. */
import type { Runtime } from '../../app/runtime.ts'
import { canRetry } from '../../core/stage.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { eventCandidate } from './outcomes.ts'
import { materialSnapshot } from './materials.ts'
import { revisionChanges } from './impact.ts'
import { currentSkillRequest } from '../skills/service.ts'
import { revalidationItems } from './revalidation.ts'
import type { Material } from '../execution/types.ts'

export function continueDomainTask(runtime: Runtime, repository: DomainRepository, caseId: string, ticketId: string, reason: string) {
  return runtime.store.atomic(() => {
    repository.assertWritable()
    assertCaseRunning(repository, caseId)
    const ticket = runtime.store.tickets.get(ticketId), assignment = ticket?.assignments.at(-1)
    // A retry is queued before DshExecutor binds its new Assignment. During that
    // short interval the same ticket's prior binding proves the existing grant.
    const binding = assignment && (repository.binding(ticketId, assignment.id)
      ?? (assignment.state === 'pending' ? ticket!.assignments.slice(0, -1).reverse()
        .map(previous => repository.binding(ticketId, previous.id)).find(Boolean) : undefined))
    if (!ticket || !binding || binding.caseId !== caseId || !repository.mandate(binding.mandateId)?.active)
      throw new Error('Task is outside the active case authorization')
    if (!ticket.ended) {
      // A person's explicit continuation may reopen a stalled Assignment. An ordinary
      // main-Agent note remains automatic and must still respect waitsForPerson.
      if (canRetry(ticket)) runtime.engine.retryTicket(ticketId)
      return runtime.engine.note(ticketId, reason)
    }
    if (binding.role === 'skill_author' && ticket.ended.by !== 'human') {
      const input = currentSkillRequest(repository, binding.skillRequestRevisionId ?? '', binding.mandateId)
      const event = repository.event(ticket.origin.triggerId)
      const candidate = repository.latest(caseId, 'skill-candidate-' + input.request.name)
      if (event?.kind !== 'skill.requested' || event.objectId !== input.revision.objectId || event.revision !== input.revision.revision
        || binding.inputSnapshot !== materialSnapshot(repository, caseId, binding.sourceIds)
        || candidate?.kind !== 'skill_candidate' || candidate.actor !== binding.sessionId
        || (candidate.value as { requestRevisionId?: string }).requestRevisionId !== input.revision.id
        || revisionChanges(repository, caseId, candidate.id).length)
        throw new Error('Skill author input or candidate changed; submit a current request before continuing')
      return runtime.engine.continueCompletedTicket(ticketId, reason)
    }
    if (ticket.ended.by === 'human' || binding.role !== 'verifier') throw new Error('Only an agent-completed exact verification can be continued; stopped tasks require explicit restoration')
    const event = repository.event(ticket.origin.triggerId), candidate = event && eventCandidate(repository, event)
    if (event?.kind !== 'candidate.submitted' || !candidate || repository.latest(caseId, candidate.objectId)?.id !== candidate.id && !reviewableRevalidationCandidate(repository, candidate)
      || binding.inputSnapshot !== materialSnapshot(repository, caseId, binding.sourceIds)
      || candidate.inputSnapshot !== binding.inputSnapshot || revisionChanges(repository, caseId, candidate.id).length && !reviewableRevalidationCandidate(repository, candidate))
      throw new Error('Verification input changed; investigate the current revision before continuing')
    // The original Engine creates its new Assignment and resumes the persisted Harness Session.
    // It preserves prior insufficient verdicts and independent read receipts as immutable history.
    return runtime.engine.continueCompletedTicket(ticketId, reason)
  })
}

/** Immutable handoff receipt; old bindings remain audit history, never silently widened. */
export function investigationHandoff(repository: DomainRepository, caseId: string, ticketId: string) {
  const receipt = repository.revisions(caseId).findLast(item => item.kind === 'delegation_message'
    && (item.value as { action?: string; ticketId?: string }).action === 'task_handoff'
    && (item.value as { ticketId?: string }).ticketId === ticketId)
  const request = receipt && repository.revision((receipt.value as { requestRevisionId: string }).requestRevisionId)
  return request?.caseId === caseId && request.kind === 'case' ? request : undefined
}
export type CaseScopeRepairReceipt = { from: string; restored: string[]; targetRevisionId?: string; blockedRequestRevisionId?: string }
/** Recover only roots omitted by the recorded legacy scoped-handoff bug. */
export function caseMaterialScopeRepair(repository: DomainRepository, caseId: string) {
  const history = repository.revisions(caseId, 'case').filter(item => item.objectId === caseId)
  const current = history.at(-1)
  const mandateId = (revision: (typeof history)[number] | undefined) => (revision?.value as { mandateId?: string } | undefined)?.mandateId ?? ''
  const mandate = repository.mandate(mandateId(current))
  if (!current || !mandate?.active) return
  const omitted = new Set<string>()
  for (let i = 1; i < history.length; i++) {
    const previous = repository.mandate(mandateId(history[i - 1])), after = history[i]!
    const next = repository.mandate(mandateId(after))
    if (previous?.id === next?.id) continue
    if (!previous?.active || !next?.active || previous.budgetId !== mandate.budgetId || next.budgetId !== mandate.budgetId) {
      omitted.clear()
      continue
    }
    const retained = new Set(next.sourceIds)
    const allows = repository.sourceScope(next.id)
    const missing = previous.sourceIds.filter(id => !retained.has(id) && !allows(id))
    if (!missing.length) continue
    const request = (after.value as { workRequest?: { continuation?: { ticketId: string } } }).workRequest
    const event = repository.event('evt-' + domainDigest([after.id, 'investigation.requested']))
    if (!request?.continuation || next.parentId !== previous.id || event?.mandateId !== next.id) {
      // An unrelated reduction may be intentional.
      omitted.clear()
      continue
    }
    for (const id of missing) omitted.add(id)
  }
  if (!omitted.size) return
  const allows = repository.sourceScope(mandate.id)
  const restored = [...omitted].filter(id => !allows(id) && repository.latest(caseId, id)?.kind === 'material')
  if (restored.length) return { current, mandate, restored }
}

export function investigationScopeChange(repository: DomainRepository, binding: import('./contracts.ts').TaskBinding) {
  if (binding.role !== 'investigator') return
  const current = repository.latest(binding.caseId, binding.caseId)
  const mandate = repository.mandate((current?.value as { mandateId?: string })?.mandateId ?? '')
  const original = repository.mandate(binding.mandateId)
  if (!mandate?.active || !original?.active || !current || investigationHandoff(repository, binding.caseId, binding.ticketId)) return
  const previous = binding.sourceIds ?? original.sourceIds
  const allows = repository.sourceScope(mandate.id)
  if (!previous.every(allows)) return
  if (binding.revalidationRevisionId) {
    const target = repository.revision(binding.revalidationRevisionId)
    const snapshot = materialSnapshot(repository, binding.caseId, previous)
    if (snapshot === binding.inputSnapshot || !target || target.caseId !== binding.caseId ||
      repository.latest(binding.caseId, target.objectId)?.id !== target.id ||
      !revalidationItems(repository, binding.caseId).some(item => item.revisionId === target.id)) return
    const ids = new Set(previous)
    for (const id of ids) {
      const source = repository.latest(binding.caseId, id)
      const replacements = source?.kind === 'material' ? (source.value as Material).supersededBy ?? [] : []
      for (const replacement of replacements) if (allows(replacement)) ids.add(replacement)
    }
    const sourceIds = [...ids].sort()
    return { expectedRevision: current.revision, sourceIds, sourceCount: sourceIds.length, addedSourceCount: sourceIds.length - previous.length,
      revalidationRevisionId: target.id, basis: domainDigest([binding.assignmentId, target.id, materialSnapshot(repository, binding.caseId, sourceIds), sourceIds]),
      reason: '所依赖的材料版本已变化，将衔接同一条结论的定向复核。原草稿与读取记录保留。' }
  }
  const previousIds = new Set(previous), originalIds = new Set(original.sourceIds)
  const sourceIds = mandate.sourceIds.filter(id => {
    if (!previousIds.has(id) && originalIds.has(id)) return false
    const source = repository.latest(binding.caseId, id)
    return source?.kind === 'material' && !(source.value as { historical?: boolean }).historical
  }).sort()
  const added = sourceIds.filter(id => !previousIds.has(id))
  if (!added.length && binding.inputSnapshot === materialSnapshot(repository, binding.caseId, previous)) return
  return { expectedRevision: current.revision, sourceIds, sourceCount: sourceIds.length, addedSourceCount: added.length, revalidationRevisionId: undefined,
    basis: domainDigest([binding.assignmentId, sourceIds, materialSnapshot(repository, binding.caseId, sourceIds)]),
    reason: added.length ? '已有新授权材料，原调查仍绑定旧来源；需按当前材料衔接调查。' : '原调查固定的材料内容已有变化，需按当前版本衔接调查。' }
}

/** Superseded exact reviews remain historical; retrying their old binding cannot review a newer candidate. */
export function supersededVerification(repository: DomainRepository, caseId: string, ticketId: string) {
  const ticket = repository.store.tickets.get(ticketId), assignment = ticket?.assignments.at(-1)
  const binding = assignment && repository.binding(ticketId, assignment.id)
  if (!ticket || binding?.caseId !== caseId || binding.role !== 'verifier') return false
  const event = repository.event(ticket.origin.triggerId), candidate = event && eventCandidate(repository, event)
  return !!candidate && repository.latest(caseId, candidate.objectId)?.id !== candidate.id && !reviewableRevalidationCandidate(repository, candidate)
}
