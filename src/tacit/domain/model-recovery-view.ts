/** Business-facing recovery view; forms still use the original recovery commands. */
import { randomUUID } from 'node:crypto'
import type { Runtime } from '../../app/runtime.ts'
import { escape as e } from '../page.ts'
import type { AccessPolicy } from './access.ts'
import type { DomainRepository } from './repository.ts'
import type { modelRecoveryGroups } from './model-recovery.ts'

export function renderRecoveryOverview(runtime: Runtime, repository: DomainRepository, caseId: string, token: string,
  access: AccessPolicy, groups: ReturnType<typeof modelRecoveryGroups>, advanced: string): string {
  const history = repository.revisions(caseId)
  const latest = history.findLast(item => item.kind === 'skill_candidate')
  const specId = latest && (latest.value as { specRevisionId?: string }).specRevisionId
  const spec = specId ? repository.revision(specId) : undefined
  const title = spec?.caseId === caseId ? (spec.value as { spec?: { title?: string } }).spec?.title : undefined
  const recent = groups.filter(group => !latest || !group.candidateRevisionId || group.candidateRevisionId === latest.id || group.tasks.some(task => task.plan.sessionId === runtime.masterId))
  const earlier = groups.filter(group => !recent.includes(group))
  const checked = latest && history.some(item => item.kind === 'skill_check' && (item.value as { candidateRevisionId?: string }).candidateRevisionId === latest.id)
  const tried = latest && history.some(item => item.kind === 'skill_trial' && (item.value as { candidateRevisionId?: string }).candidateRevisionId === latest.id)
  const url = '/tacit/workbench?' + new URLSearchParams({ case: caseId, view: 'skills', ...(latest ? { candidate: latest.id } : {}) })
  const hidden = (name: string, value: string) => '<input type="hidden" name="' + name + '" value="' + e(value) + '">'
  const render = (group: typeof groups[number]) => {
    const coordinator = group.tasks.some(task => !task.plan.ticketId)
    const action = coordinator ? '授权并继续当前事项' : group.tasks.length === 1 ? '授权并继续此任务' : '授权并继续这 ' + group.tasks.length + ' 项任务'
    const causes = [...new Set(group.tasks.flatMap(task => task.plan.calls.map(call => call.reason)))]
    const blocked = group.tasks.find(task => task.plan.blocked)?.plan.blocked
    const allowed = access.roles.some(role => ['approver', 'admin'].includes(role))
    return '<section class="wb-task dt-recovery-group"><h3>' + e(group.title) + (group.version ? ' · 第 ' + group.version + ' 版' : '') + '</h3>'
      + '<p>本次授权继续以下 ' + group.tasks.length + ' 项工作：</p><ul>'
      + group.tasks.map(task => '<li>' + e(task.purpose) + '</li>').join('') + '</ul>'
      + (causes.length ? '<p>受阻原因：' + e(causes.join('；')) + '。</p>' : '')
      + (blocked ? '<p role="status">暂不能恢复：' + e(blocked) + '</p>' : !allowed ? '<p>需要有恢复授权权限的账号确认。</p>'
        : '<form method="post" action="/tacit/recovery/continue-group">' + hidden('token', token) + hidden('key', randomUUID())
          + hidden('caseId', caseId) + hidden('groupId', group.id) + hidden('expectedDigest', group.digest)
          + '<label>连接再次中断时<select name="recoveryMode"><option value="once" selected>停下并通知我</option>'
          + (group.tasks.every(task => task.plan.generation) ? '<option value="transient-2">每项原工作最多自动续接 2 次</option>' : '') + '</select></label>'
          + '<label class="wb-check"><input type="checkbox" required name="confirmation" value="retain-unknown-and-continue">'
          + '<span>我同意保留先前结果或费用未知的调用记录，并允许上述 ' + group.tasks.length + ' 项工作继续使用模型，可能产生新的费用。</span></label>'
          + '<button type="submit" class="button primary">' + action + '</button></form>') + '</section>'
  }
  const coordinators = recent.filter(group => group.tasks.some(task => !task.plan.ticketId))
  const workers = recent.filter(group => !coordinators.includes(group))
  return '<article id="model-recovery"><h2>继续工作</h2>'
    + coordinators.map(render).join('')
    + (latest && title ? '<div class="dt-recovery-current"><p class="muted">最新生成的 Skill</p><h3>' + e(title) + ' · 第 ' + latest.revision + ' 版</h3><p>'
      + [checked ? '独立核验已提交' : '尚未提交独立核验', tried ? '隔离试用已提交' : '尚未提交隔离试用'].join(' · ')
      + '</p><p class="muted">提交不代表核验通过、真实业务验证或发布批准。</p></div>' : '')
    + (recent.length ? (coordinators.length && workers.length ? '<details><summary>其他待恢复任务 · ' + workers.length + ' 组</summary>' + workers.map(render).join('') + '</details>' : workers.map(render).join(''))
      : '<p><strong>最新 Skill 没有需要你确认的恢复操作。</strong></p><p>下方是较早 Skill 的未完成工作，不是刚完成的核验再次中断；不用为了查看最新成果逐项恢复它们。</p>'
        + '<p><a class="button" data-tacit-drawer="技能内容" href="' + e(url) + '">查看最新 Skill</a></p>')
    + (earlier.length ? '<details class="dt-recovery-earlier"><summary>较早的工作 · ' + earlier.reduce((n, group) => n + group.tasks.length, 0) + ' 项</summary>'
      + '<p>仅当你还要完成下面这份成果的历史核验或试用时才恢复；这些记录会保留，不会自动重跑。</p>' + earlier.map(render).join('') + '</details>' : '')
    + '<details class="dt-recovery-technical"><summary>调用记录与逐项处理（高级）</summary>' + advanced + '</details></article>'
}
