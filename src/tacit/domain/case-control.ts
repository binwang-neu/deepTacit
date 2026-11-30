/** Human case stop/resume composes existing Engine, Sessions, ledger and Source controls. */
import { reconcileObservedInbox } from './observations.ts'
import { z } from 'zod'
import type { Runtime } from '../../app/runtime.ts'
import type { DomainRepository } from './repository.ts'
import { domainDigest } from './repository.ts'
import type { BudgetLedger } from './budget.ts'
import { caseControlRecord, caseIsStopped, CASE_CONTROL_OBJECT } from './case-control-state.ts'
import { currentDelegation, setDelegationState } from './delegation.ts'
import { workerSessionId } from '../../executor/dsh.ts'
import { coordinatorSessions } from './coordinator.ts'

export interface CaseControlStatus { phase: 'active' | 'stopping' | 'stopped'; revision: number; digest: string; pendingUnknown: number; canControl: boolean; canStop?: boolean }
export function caseControlStatus(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, caseId: string, caseCalls = ledger.calls(caseId)): CaseControlStatus {
  const record = caseControlRecord(repository, caseId), value = record?.value
  const coordinators = coordinatorSessions(runtime, caseId)
  const sessions = new Set(value?.tickets.map(item => item.sessionId) ?? [])
  for (const id of coordinators) sessions.add(id)
  const calls = caseCalls.filter(call => sessions.has(call.sessionId))
  const unknown = calls.filter(call => call.state === 'unknown' && !call.retryAuthorization).map(call => call.callId).sort()
  const interrupted = value?.coordinatorInterruptions ?? (value?.masterInterrupted ? [{ sessionId: runtime.masterId, turn: value.masterTurn }] : [])
  const busy = value?.action === 'stop' && (calls.some(call => ['reserved', 'dispatched'].includes(call.state))
    || value.tickets.some(item => runtime.sessions?.activity?.(item.sessionId)?.running || runtime.executor?.stopPending?.(item.id))
    || interrupted.some(({ sessionId, turn }) => {
      const activity = runtime.sessions?.activity?.(sessionId)
      return activity?.running && activity.turn === turn
    }))
  const ownTickets = runtime.store.tickets.open().filter(ticket => (ticket.origin?.triggerId && repository.event(ticket.origin.triggerId)?.caseId === caseId)
    || !!ticket.origin && repository.taskDescriptor(ticket.id)?.caseId === caseId)
  const pending = runtime.store.threads.active().some(thread => [...thread.pending, ...(thread.evaluating?.triggerIds ?? [])].some(id => repository.event(id)?.caseId === caseId))
    || coordinators.some(sessionId => (runtime.sessions?.pendingRelayTriggers?.(sessionId) ?? []).some(id => repository.event(id)?.caseId === caseId))
  const canStop = caseCalls.some(call => ['reserved', 'dispatched'].includes(call.state)) || ownTickets.some(ticket =>
    runtime.sessions?.activity?.(workerSessionId(ticket.id))?.running || ['pending', 'running'].includes(ticket.assignments.at(-1)?.state ?? ''))
    || coordinators.some(sessionId => {
      const coordinator = runtime.sessions?.activity?.(sessionId)
      return coordinator?.running && coordinator.inputEventIds?.some(id => repository.event(id)?.caseId === caseId)
    })
    || pending && !(coordinators.length === 1 ? ledger.sessionCalls(coordinators[0]!, ['unknown']) : calls)
      .some(call => call.state === 'unknown' && !call.retryAuthorization)
  return { phase: value?.action !== 'stop' ? 'active' : busy ? 'stopping' : 'stopped', revision: record?.revision.revision ?? 0,
    digest: domainDigest([caseId, record?.revision.id ?? null, unknown]), pendingUnknown: unknown.length,
    canControl: !repository.readOnly(), canStop }
}
export const CaseControlCommand = z.object({ key: z.string().min(1).max(200), caseId: z.string().min(1).max(200),
  action: z.enum(['stop', 'resume']), expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), actor: z.string().min(1).max(200),
  confirmation: z.literal('retain-unknown-and-continue').optional() }).strict()
export function controlCase(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, raw: unknown) {
  const input = CaseControlCommand.parse(raw)
  return repository.toolWrite(input.caseId, 'case-control:' + input.key, input, () => {
    if (repository.latest(input.caseId, input.caseId)?.kind !== 'case') throw new Error('未知事项')
    const state = caseControlStatus(runtime, repository, ledger, input.caseId), old = caseControlRecord(repository, input.caseId)
    const coordinators = coordinatorSessions(runtime, input.caseId)
    if (state.digest !== input.expectedDigest) throw new Error('事项状态已变化，请刷新后操作；没有重复执行。')
    const save = (value: z.infer<typeof import('./case-control-state.ts').CaseControlValue>) => repository.write({
      key: 'case-control-write:' + input.key, caseId: input.caseId, objectId: CASE_CONTROL_OBJECT, kind: 'artifact',
      expectedRevision: old?.revision.revision ?? 0, inputSnapshot: input.expectedDigest, actor: input.actor, origin: 'user', value })
    if (input.action === 'stop') {
      if (caseIsStopped(repository, input.caseId)) return old!.revision
      const tickets = runtime.store.tickets.open().filter(ticket => repository.event(ticket.origin.triggerId)?.caseId === input.caseId
        || repository.taskDescriptor(ticket.id)?.caseId === input.caseId)
      const assigned = new Set(runtime.store.tickets.list().map(ticket => ticket.origin.triggerId))
      const pending = [...new Set(runtime.store.threads.active().flatMap(thread => [...thread.pending, ...(thread.evaluating?.triggerIds ?? [])]))]
        .filter(id => repository.event(id)?.caseId === input.caseId && !assigned.has(id))
      for (const row of runtime.store.db.prepare("SELECT value FROM effect WHERE kind='source_ingest'").all()) {
        const eventId = (JSON.parse(String(row.value)) as { eventId?: string }).eventId
        if (eventId && repository.event(eventId)?.caseId === input.caseId && !assigned.has(eventId) && !pending.includes(eventId)) pending.push(eventId)
      }
      const queuedRelays = coordinators.flatMap(id => runtime.sessions?.pendingRelayTriggers?.(id) ?? [])
      for (const id of queuedRelays) if (repository.event(id)?.caseId === input.caseId && runtime.engine.candidate(id) && !pending.includes(id)) pending.push(id)
      const delegation = currentDelegation(repository, input.caseId)
      const coordinatorInterruptions = coordinators.flatMap(sessionId => {
        const activity = runtime.sessions?.activity?.(sessionId)
        const activeCall = ledger.calls(input.caseId).some(call => call.sessionId === sessionId && ['reserved', 'dispatched'].includes(call.state))
        const eventCases = activity?.inputEventIds?.map(id => repository.event(id)?.caseId) ?? []
        const interrupt = sessionId !== runtime.masterId ? !!activity?.running || activeCall
          : eventCases.length ? !!activity?.running && eventCases.every(id => id === input.caseId) : activeCall
        return interrupt ? [{ sessionId, ...(activity?.turn !== undefined ? { turn: activity.turn } : {}) }] : []
      })
      const master = coordinatorInterruptions.find(item => item.sessionId === runtime.masterId)
      const value = { schema: 'deeptacit.case-control.v1' as const, action: 'stop' as const, stopId: domainDigest([input.caseId, input.key]),
        at: new Date().toISOString(), actor: input.actor, tickets: [] as { id: string; endedAt: string; sessionId: string }[], pendingTriggerIds: pending,
        masterInterrupted: !!master, coordinatorInterruptions, delegationWasActive: delegation?.value.state === 'active',
        eventCursor: Number(runtime.store.db.prepare('SELECT COALESCE(MAX(rowid),0) n FROM tacit_domain_event WHERE case_id=?').get(input.caseId)!.n),
        ...(master?.turn !== undefined ? { masterTurn: master.turn } : {}) }
      // Install the fence before cancelling anything; after-commit worker cancellation cannot race a new dispatch.
      const revision = save(value)
      if (delegation?.value.state === 'active') setDelegationState(repository, { key: 'case-stop-' + input.key, caseId: input.caseId,
        expectedRevision: delegation.revision.revision, state: 'paused', actor: input.actor })
      for (const ticket of tickets) {
        const stopped = runtime.engine.stopTicket(ticket.id, '事项统一停止：' + value.stopId)
        value.tickets.push({ id: ticket.id, endedAt: stopped.ended!.at, sessionId: workerSessionId(ticket.id) })
      }
      for (const id of pending) if (runtime.engine.candidate(id)) runtime.engine.decide(id, { kind: 'ignore', reason: '事项已停止，原请求保留等待明确继续。' })
      // Persist the exact stopped set in the same atomic operation, never mutate history in place.
      const final = repository.write({ key: 'case-control-stopped-set:' + input.key, caseId: input.caseId, objectId: CASE_CONTROL_OBJECT, kind: 'artifact',
        expectedRevision: revision.revision, inputSnapshot: input.expectedDigest, actor: input.actor, origin: 'user', value })
      runtime.store.afterCommit(() => {
        for (const sessionId of coordinators) runtime.sessions?.withdrawRelays?.(sessionId, id => repository.event(id)?.caseId === input.caseId)
        for (const { sessionId } of coordinatorInterruptions) runtime.sessions.interrupt(sessionId, true)
      })
      return final
    }
    if (!old || state.phase === 'active') throw new Error('事项当前未停止')
    if (state.phase !== 'stopped') throw new Error('正在停止，请等待当前执行确认结束后继续。')
    if (state.pendingUnknown && !input.confirmation) throw new Error('继续前需确认保留本事项的未知结果与费用记录。')
    const sessions = new Set([...old.value.tickets.map(item => item.sessionId), ...coordinators])
    for (const call of ledger.calls(input.caseId).filter(call => sessions.has(call.sessionId) && call.state === 'unknown' && !call.retryAuthorization))
      ledger.authorizeUnknownRetry(call.callId, input.actor, '用户在“继续事项”中明确确认保留本事项未知记录，仅恢复这些原 Session。')
    const value = { ...old.value, action: 'resume' as const, at: new Date().toISOString(), actor: input.actor,
      resumedTicketIds: [] as string[], skippedTicketIds: [] as string[] }
    const arrived = old.value.eventCursor === undefined ? [] : runtime.store.db.prepare('SELECT id FROM tacit_domain_event WHERE case_id=? AND rowid>?').all(input.caseId, old.value.eventCursor).map(row => String(row.id))
    const revision = save(value)
    for (const item of old.value.tickets) {
      const ticket = runtime.store.tickets.get(item.id)
      if (ticket?.ended?.by !== 'human' || ticket.ended.outcome !== 'stopped' || ticket.ended.at !== item.endedAt) { value.skippedTicketIds.push(item.id); continue }
      runtime.engine.resumeStoppedTicket(item.id, '用户继续事项：沿原 Session、检查点及原件继续，已完成工作不重跑。')
      value.resumedTicketIds.push(item.id)
    }
    const delegation = currentDelegation(repository, input.caseId)
    if (old.value.delegationWasActive && delegation?.value.state === 'paused') setDelegationState(repository, { key: 'case-resume-' + input.key, caseId: input.caseId,
      expectedRevision: delegation.revision.revision, state: 'active', actor: input.actor })
    reconcileObservedInbox(runtime, repository, input.caseId)
    for (const id of new Set([...old.value.pendingTriggerIds, ...arrived])) if (!runtime.engine.candidate(id)) {
      if (runtime.store.triggers.get(id)) runtime.engine.reevaluate(id)
      else if (repository.event(id)) runtime.effects.enqueue('source_ingest', 'case-resume:' + value.stopId + ':' + id, { source: 'tacit', eventId: id })
    }
    return repository.write({ key: 'case-control-resumed-set:' + input.key, caseId: input.caseId, objectId: CASE_CONTROL_OBJECT, kind: 'artifact',
      expectedRevision: revision.revision, inputSnapshot: input.expectedDigest, actor: input.actor, origin: 'user', value })
  })
}
