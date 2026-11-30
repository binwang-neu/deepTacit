import { Later } from '../../app/effects.ts'
import type { Runtime } from '../../app/runtime.ts'
import type { ModelConfig } from '../deepseek.ts'
import { requestWorkTask } from '../work-graph/tasks.ts'
import type { BudgetLedger } from './budget.ts'
import { caseIsStopped } from './case-control-state.ts'
import { coordinatorSessions } from './coordinator.ts'
import { currentDelegation, delegationGoal } from './delegation.ts'
import { providerReadiness, providerReadinessText } from './provider-readiness.ts'
import { withReadProjection } from './read-projection.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { authorizedReviewNote, readyHandoffReviews, requestHandedOffReview, revalidationHandoff, reviewHandoffTargets } from './revalidation-handoff.ts'

const issueKey = (caseId: string) => 'review-dispatch-issue:' + caseId
export function reviewDispatchIssue(repository: DomainRepository, caseId: string): string | undefined {
  return repository.store.db.prepare('SELECT value FROM tacit_domain_meta WHERE key=?').get(issueKey(caseId))?.value as string | undefined
}

/** Advance an existing handoff using the normal exact-target command and Source event. */
export async function dispatchSavedReview(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, caseId: string,
  configuration: () => ModelConfig | Promise<ModelConfig>): Promise<boolean> {
  const active = () => !runtime.lifetime.aborted && !repository.readOnly() && !runtime.store.settings().paused && !caseIsStopped(repository, caseId)
  if (!active()) return true
  const delegation = currentDelegation(repository, caseId)
  if (!delegation || delegation.value.state === 'completed') return false
  if (delegation.value.state === 'paused') return true
  const db = repository.store.db
  const setIssue = (reason?: string) => {
    if (reason) db.prepare('INSERT INTO tacit_domain_meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value').run(issueKey(caseId), reason)
    else if (reviewDispatchIssue(repository, caseId)) db.prepare('DELETE FROM tacit_domain_meta WHERE key=?').run(issueKey(caseId))
  }
  const coordinators = coordinatorSessions(runtime, caseId)
  const canCoordinate = () => {
    const calls = coordinators.flatMap(sessionId => ledger.sessionCalls(sessionId, ['reserved', 'dispatched', 'unknown'])
      .filter(call => call.caseId === caseId || coordinators.length === 1))
    if (calls.some(call => call.state === 'unknown' && !call.retryAuthorization)) { setIssue(); return false }
    return !calls.some(call => call.state === 'reserved' || call.state === 'dispatched')
      && !coordinators.some(id => runtime.sessions?.activity?.(id)?.running || runtime.sessions?.pendingRelayTriggers?.(id)?.length)
  }
  if (!canCoordinate()) return true
  let config: ModelConfig | undefined
  const readiness = await providerReadiness(ledger, async () => config = await configuration())
  if (!active() || !canCoordinate() || currentDelegation(repository, caseId)?.revision.id !== delegation.revision.id) return true

  const state = withReadProjection(repository, () => {
    const goal = delegationGoal(repository, caseId)
    if (!goal) return
    const approved = new Map(repository.revisions(caseId).slice(goal.index)
      .flatMap(receipt => (reviewHandoffTargets(receipt) ?? []).map(target => [domainDigest(target), receipt] as const)))
    if (!approved.size) return
    const plan = revalidationHandoff(repository, caseId)
    const remaining = plan.targets.filter(target => approved.has(domainDigest(target)))
    return { approved, remaining, ready: readyHandoffReviews(plan, remaining) }
  })
  if (!state?.remaining.length) { setIssue(); return false }
  if (!state.ready.length) { setIssue(); return true }
  return repository.store.atomic(() => {
    if (readiness.state !== 'unchecked' || !config) { setIssue(providerReadinessText(readiness)); return true }
    const current = repository.latest(caseId, caseId)
    const mandate = repository.mandate((current?.value as { mandateId?: string } | undefined)?.mandateId ?? '')
    if (!current || !mandate?.active || !mandate.sourceIds.length || !repository.mandate(delegation.value.mandateId)?.active) {
      setIssue('当前材料授权不可用。请在「信息源」核对授权。'); return true
    }
    try { ledger.checkBudgetCapacity(mandate.budgetId, caseId, 1, config.maxOutputTokens ?? 0, config.timeoutMs) }
    catch { setIssue('事项预算无法容纳下一次模型调用。请在「当前工作 → 详情」核对用量与预算。'); return true }
    for (const target of state.ready) {
      const identity = domainDigest(target), receipt = state.approved.get(identity)!
      const key = 'scheduled-review-' + domainDigest([receipt.id, identity])
      const request = requestHandedOffReview(repository, receipt, approvalId => requestWorkTask(repository,
        { key, caseId, actor: 'delegation-coordinator', expectedRevision: current.revision,
          purpose: 'build_work_graph', revalidationRevisionId: target.revisionId, note: authorizedReviewNote }, undefined, approvalId))
      if (!request) continue
      setIssue()
      return true
    }
    setIssue('原复核所需的材料权限或预算授权已变化。请核对「信息源」与事项预算，再交办仍需处理的结果。')
    return true
  })
}

export function installReviewDispatch(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger,
  configuration: () => ModelConfig | Promise<ModelConfig>): void {
  runtime.effects.handle('review_dispatch', async ({ caseId }) => {
    if (await dispatchSavedReview(runtime, repository, ledger, caseId, configuration)) throw new Later()
  }, { limit: () => runtime.store.settings().paused ? 0 : 1, retry: [10_000, 60_000] })
  if (repository.readOnly()) return
  for (const row of repository.store.db.prepare("SELECT DISTINCT case_id FROM tacit_revision WHERE object_id GLOB 'review-handoff-*'").all()) {
    const caseId = String(row.case_id)
    if (!runtime.effects.pending('review_dispatch', caseId)) repository.queueReviewDispatch(caseId)
  }
}
