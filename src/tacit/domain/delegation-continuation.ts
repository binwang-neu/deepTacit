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

/** Recheck on POST, including races with another tab and the original unknown-fee protection. */
export function continueDelegation(runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger, commands: DomainCommands, raw: unknown) {
  const id = z.string().min(1).max(200)
  const input = z.object({ key: id, caseId: id, expectedRevision: z.number().int().positive(), actor: id }).strict().parse(raw)
  return repository.toolWrite(input.caseId, 'delegation-continue:' + input.key, input, () => {
    const state = workbenchState(runtime, repository, ledger, input.caseId, true)
    if (state.skillRepairs?.length || state.taskContinuations?.length || !workbenchStatus(state, input.caseId).canContinue) throw new Error('工作状态已变化，请刷新。受阻任务请在“修复与续跑”中续接原任务；未知调用请在“恢复任务”中确认。')
    return commands.delegate({ ...input, message: '继续' })
  })
}

/** Only an explicit form submission starts coordination. The drawer always reflects current server state. */
export function delegationContinuationSection(state: WorkbenchState, current: WorkCase, token: string): string {
  if (!state.delegation || !(state.skillRepairs?.length || state.taskContinuations?.length || state.routingBlocker || state.delegation.delivery?.pending || state.failed)) return ''
  const status = workbenchStatus(state, current.id)
  const hidden = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${e(value)}">`
  const content = '<article id="delegation-continuation"><h2>修复与续跑</h2><p>' + e(status.title) + '</p><p>' + e(status.description) + '</p>' +
    (state.routingBlocker?.code === 'authorization' ? '<p><a data-tacit-drawer="信息来源" href="/tacit/workbench?' + e(new URLSearchParams({ case: current.id, view: 'materials' })) + '">检查来源与连接权限 →</a></p>' : '') +
    (state.skillRepairs?.length ? state.skillRepairs.map(plan => '<section><h3>' + e(plan.title) + '</h3><p>' + e(plan.reason) + '</p><p>已保存草稿第 ' + e(plan.draftRevision) + ' 版。恢复原作者 Session，只修路由范围并提交；已有能力和证据保留。</p>' + (plan.blocked ? '<p role="status">' + e(plan.blocked) + '</p>' : '<form method="post" action="/tacit/skills/repair-and-continue">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current.id) + hidden('ticketId', plan.ticketId) + hidden('draftRevisionId', plan.draftRevisionId) + '<button type="submit">修复草稿并继续</button></form>') + '</section>').join('') : state.taskContinuations?.length ? state.taskContinuations.map(plan => '<section><h3>' + e(plan.title) + '</h3><p>' + e(plan.reason) + '</p>' + (plan.blocked ? '<p role="status">' + e(plan.blocked) + '</p>' : '<p>' + (plan.scopeChange ? e(plan.scopeChange.reason) + '新任务使用当前授权材料；旧Session和提交记录保留。' : '条件修复或补充后，从原任务已有结果继续。') + '</p><form method="post" action="/tacit/tasks/continue">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current.id) + hidden('ticketId', plan.ticketId) + hidden('expectedDigest', plan.expectedDigest) + '<button type="submit">' + (plan.scopeChange ? '衔接新材料并继续' : '继续原任务') + '</button></form>') + '</section>').join('') : status.canContinue ? '<p>系统将核对当前目标、权限和已有成果，从尚未完成的步骤继续。已完成任务、原件和历史记录保留。</p><form method="post" action="/tacit/delegation/continue">' +
      hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current.id) + hidden('expectedRevision', current.revision) +
      '<button type="submit">继续已保存任务</button></form>'
      : state.callHistory?.recoveryTasks?.length ? '<p><a href="#model-recovery">核对未知调用并恢复原任务 →</a></p>'
        : '<p>当前状态不允许直接续跑；请先处理上方具体原因。进行中的任务会自行衔接。</p>') + '</article>'
  const actionable = state.skillRepairs?.some(plan => !plan.blocked) || state.taskContinuations?.some(plan => !plan.blocked)
  return state.callHistory?.recoveryTasks?.length && !actionable && !status.canContinue
    ? '<details class="dt-recovery-other"><summary>其他阻断与处理详情</summary>' + content + '</details>' : content
}
