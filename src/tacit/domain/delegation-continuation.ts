/** Product continuation uses the existing delegated Source event; it cannot recover unknown model calls. */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Runtime } from '../../app/runtime.ts'
import type { WorkCase } from '../model.ts'
import { escape as e } from '../page.ts'
import type { BudgetLedger } from './budget.ts'
import type { DomainCommands } from './commands.ts'
import type { DomainRepository } from './repository.ts'
import { workbenchState } from './workbench-state.ts'
import { workbenchStatus, type WorkbenchState } from './workbench-view.ts'
import { caseMaterialScopeRepair, type CaseScopeRepairReceipt } from './task-actions.ts'
import { delegationRoutingBlockers } from './delegation.ts'
import { domainDigest } from './repository.ts'
import { revalidationRequest } from './revalidation-context.ts'
import { revalidationItems } from './revalidation.ts'

/** Recheck on POST, including races with another tab and the original unknown-fee protection. */
export function continueDelegation(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, commands: DomainCommands, raw: unknown) {
  const id = z.string().min(1).max(200)
  const input = z.object({ key: id, caseId: id, expectedRevision: z.number().int().positive(), actor: id, scopeOnly: z.literal('true').optional() }).strict().parse(raw)
  return repository.toolWrite(input.caseId, 'delegation-continue:' + input.key, input, () => {
    const state = workbenchState(runtime, repository, ledger, input.caseId, true)
    const status = workbenchStatus(state, input.caseId)
    const repair = state.caseScopeRepairCount && caseMaterialScopeRepair(repository, input.caseId)
    const canRepair = !!repair && !state.readOnly && state.delegation?.state === 'active'
      && state.caseControl?.phase !== 'stopped' && state.caseControl?.phase !== 'stopping'
    if (input.scopeOnly && !canRepair) throw new Error('材料范围已变化，或当前事项处于停止状态。请刷新后核对。')
    if (repair && canRepair && (input.scopeOnly || status.canContinue)) {
      if (repair.current.revision !== input.expectedRevision) throw new Error('事项版本已变化，请刷新后继续。')
      const blocked = delegationRoutingBlockers(repository, input.caseId).findLast(item => item.code === 'authorization' && item.role === 'investigator'
        && repository.event(item.triggerId)?.kind === 'investigation.requested')
      const event = blocked && repository.event(blocked.triggerId)
      const oldRequest = event && repository.objectRevision(input.caseId, event.objectId, event.revision)
      const target = oldRequest && revalidationRequest(repository, oldRequest)
      const grant = repository.authorize({ ...repair.mandate, id: 'case-scope-repair-' + domainDigest([repair.current.id, repair.restored]),
        sourceIds: [...new Set([...repair.mandate.sourceIds, ...repair.restored])].sort(), parentId: undefined, actor: input.actor })
      const retry = target && oldRequest && repository.latest(input.caseId, target.objectId)?.id === target.id
        && revalidationItems(repository, input.caseId).some(item => item.revisionId === target.id)
        && !repository.store.tickets.list().some(ticket => ticket.origin.triggerId === event!.id)
      const receipt: CaseScopeRepairReceipt = { from: repair.current.id, restored: repair.restored,
        ...(retry ? { targetRevisionId: target.id, blockedRequestRevisionId: oldRequest.id } : {}) }
      const fixed = repository.write({ key: 'case-scope-repair:' + input.key, caseId: input.caseId, objectId: input.caseId,
        kind: 'case', expectedRevision: repair.current.revision, inputSnapshot: repair.current.inputSnapshot, actor: input.actor, origin: 'user',
        value: { ...(repair.current.value as object), mandateId: grant.id, caseScopeRepair: receipt } })
      if (input.scopeOnly) return fixed
      const result = commands.delegate({ key: input.key, caseId: input.caseId, actor: input.actor, expectedRevision: fixed.revision, message: '继续' })
      if (retry) {
        const current = repository.latest(input.caseId, input.caseId)!
        commands.requestWorkTask({ key: 'scope-repair-revalidation-' + domainDigest([fixed.id, target.id]), actor: input.actor,
          caseId: input.caseId, expectedRevision: current.revision, purpose: 'build_work_graph', revalidationRevisionId: target.id,
          note: '授权范围已恢复，续接此前未派发的确切复核。仅复核原目标及直接关联证据。' })
      }
      return result
    }
    if (state.skillRepairs?.length || state.taskContinuations?.length || !status.canContinue) throw new Error('工作状态已变化，请刷新。受阻任务请在“修复与续跑”中续接原任务；未知调用请在“恢复任务”中确认。')
    return commands.delegate({ ...input, message: '继续' })
  })
}

/** Only an explicit form submission starts coordination. The drawer always reflects current server state. */
export function delegationContinuationSection(state: WorkbenchState, current: WorkCase, token: string): string {
  if (!state.delegation || !(state.skillRepairs?.length || state.taskContinuations?.length || state.routingBlocker || state.delegation.delivery?.pending || state.failed)) return ''
  const status = workbenchStatus(state, current.id)
  const hidden = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${e(value)}">`
  const continueForm = (label: string, scopeOnly = false) => '<form method="post" action="/tacit/delegation/continue">'
    + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current.id) + hidden('expectedRevision', current.revision)
    + (scopeOnly ? hidden('scopeOnly', 'true') : '')
    + '<button type="submit">' + label + '</button></form>'
  const scopeRepair = !!state.caseScopeRepairCount && !state.readOnly && state.delegation.state === 'active'
    && state.caseControl?.phase !== 'stopped' && state.caseControl?.phase !== 'stopping'
  const content = '<article id="delegation-continuation"><h2>修复与续跑</h2><p>' + e(status.title) + '</p><p>' + e(status.description) + '</p>' +
    (state.routingBlocker?.code === 'authorization' ? '<p><a class="button secondary" data-tacit-drawer="信息来源" href="/tacit/workbench?' + e(new URLSearchParams({ case: current.id, view: 'materials' })) + '">检查来源与连接权限 →</a></p>' : '') +
    (scopeRepair ? '<p>可恢复 ' + e(state.caseScopeRepairCount) + ' 份仍有原授权的材料。' + (!status.canContinue ? '续跑需另行处理当前阻断。' : '') + '</p>'
      + continueForm(status.canContinue ? '恢复材料范围并继续' : '恢复材料范围', !status.canContinue)
      : state.skillRepairs?.length ? state.skillRepairs.map(plan => '<section><h3>' + e(plan.title) + '</h3><p>' + e(plan.reason) + '</p><p>已保存草稿第 ' + e(plan.draftRevision) + ' 版。恢复原作者 Session，只修路由范围并提交；已有能力和证据保留。</p>' + (plan.blocked ? '<p role="status">' + e(plan.blocked) + '</p>' : '<form method="post" action="/tacit/skills/repair-and-continue">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current.id) + hidden('ticketId', plan.ticketId) + hidden('draftRevisionId', plan.draftRevisionId) + '<button type="submit">修复草稿并继续</button></form>') + '</section>').join('') : state.taskContinuations?.length ? state.taskContinuations.map(plan => '<section><h3>' + e(plan.title) + '</h3><p>' + e(plan.reason) + '</p>' + (plan.blocked ? '<p role="status">' + e(plan.blocked) + '</p>' : '<p>' + (plan.scopeChange ? e(plan.scopeChange.reason) + '新任务使用当前授权材料；旧Session和提交记录保留。' : '条件修复或补充后，从原任务已有结果继续。') + '</p><form method="post" action="/tacit/tasks/continue">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current.id) + hidden('ticketId', plan.ticketId) + hidden('expectedDigest', plan.expectedDigest) + '<button type="submit">' + (plan.scopeChange ? '衔接新材料并继续' : '继续原任务') + '</button></form>') + '</section>').join('') : status.canContinue ? '<p>系统将核对当前目标、权限和已有成果，从尚未完成的步骤继续。已完成任务、原件和历史记录保留。</p>' + continueForm('继续已保存任务')
      : state.callHistory?.recoveryTasks?.length ? '<p><a class="button secondary" href="#model-recovery">核对未知调用并恢复原任务 →</a></p>'
        : '<p>当前状态不允许直接续跑；请先处理上方具体原因。进行中的任务会自行衔接。</p>') + '</article>'
  const actionable = state.skillRepairs?.some(plan => !plan.blocked) || state.taskContinuations?.some(plan => !plan.blocked)
  return state.callHistory?.recoveryTasks?.length && !actionable && !status.canContinue && !scopeRepair
    ? '<details class="dt-recovery-other"><summary>其他阻断与处理详情</summary>' + content + '</details>' : content
}
