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
    const blocked = group.tasks.find(task => task.plan.blocked)?.plan.blocked
    const allowed = access.roles.some(role => ['approver', 'admin'].includes(role))
    return '<section class="wb-task dt-recovery-group"><h3>' + e(group.title) + (group.version ? ' · 第 ' + group.version + ' 版' : '') + '</h3>'
      + '<p>这次恢复会继续以下 ' + group.tasks.length + ' 项原工作，不重新编制技能：</p><ul>'
      + group.tasks.map(task => '<li>' + e(task.purpose) + '</li>').join('') + '</ul>'
      + (blocked ? '<p role="status">暂不能恢复：' + e(blocked) + '</p>' : !allowed ? '<p>需要有恢复授权权限的账号确认。</p>'
        : '<form method="post" action="/tacit/recovery/continue-group">' + hidden('token', token) + hidden('key', randomUUID())
          + hidden('caseId', caseId) + hidden('groupId', group.id) + hidden('expectedDigest', group.digest)
          + '<label>连接再次中断时<select name="recoveryMode"><option value="once" selected>停下并通知我</option>'
          + (group.tasks.every(task => task.plan.generation) ? '<option value="transient-2">每项原工作最多自动续接 2 次</option>' : '') + '</select></label>'
          + '<label class="wb-check"><input type="checkbox" required name="confirmation" value="retain-unknown-and-continue">'
          + '<span>保留原未知记录，允许上面 ' + group.tasks.length + ' 项工作继续产生模型费用；不恢复其他工作。</span></label>'
          + '<button type="submit" class="button primary">确认并恢复' + (group.tasks.length > 1 ? '这 ' + group.tasks.length + ' 项工作' : '工作') + '</button></form>') + '</section>'
  }
  return '<article id="model-recovery"><h2>继续工作</h2>'
    + (latest && title ? '<div class="dt-recovery-current"><p class="muted">最新生成的 Skill</p><h3>' + e(title) + ' · 第 ' + latest.revision + ' 版</h3><p>'
      + [checked ? '独立核验已提交' : '尚未提交独立核验', tried ? '隔离试用已提交' : '尚未提交隔离试用'].join(' · ')
      + '</p><p class="muted">提交不代表核验通过、真实业务验证或发布批准。</p></div>' : '')
    + (recent.length ? '<p>系统已按原工作范围整理好恢复项。请核对要继续的成果，无需选择内部会话。</p>' + recent.map(render).join('')
      : '<p><strong>最新 Skill 没有需要你确认的恢复操作。</strong></p><p>下方是较早 Skill 的未完成工作，不是刚完成的核验再次中断；不用为了查看最新成果逐项恢复它们。</p>'
        + '<p><a class="button" data-tacit-drawer="技能内容" href="' + e(url) + '">查看最新 Skill</a></p>')
    + (earlier.length ? '<details class="dt-recovery-earlier"><summary>较早的工作 · ' + earlier.reduce((n, group) => n + group.tasks.length, 0) + ' 项</summary>'
      + '<p>仅当你还要完成下面这份成果的历史核验或试用时才恢复；这些记录会保留，不会自动重跑。</p>' + earlier.map(render).join('') + '</details>' : '')
    + '<details class="dt-recovery-technical"><summary>调用记录与逐项处理（高级）</summary>' + advanced + '</details></article>'
}
