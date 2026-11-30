/** Human-readable impact guidance using the same exact-revision projection as command admission. */
import { escape as e } from '../page.ts'
import type { DomainRepository } from './repository.ts'
import { revalidationItems } from './revalidation.ts'
import { viewUrl } from './workbench-view.ts'
import { observationAcquisition } from './observations.ts'
import type { Material } from '../execution/types.ts'
import { delegationGoal } from './delegation.ts'
import { domainDigest } from './repository.ts'
import { activeReviewHandoffs, revalidationHandoff, unassignedHandoffReviews } from './revalidation-handoff.ts'
import { REVALIDATION_HANDOFF } from '../platform-navigation.ts'

export function revalidationSection(repository: DomainRepository, caseId: string, options?: { token: string; blocked?: string }) {
  const items = revalidationItems(repository, caseId)
  const revisions = repository.revisions(caseId)
  if (!items.length) return ''
  const inProgress = items.filter(item => ['queued', 'running'].includes(item.status)).length
  const verifying = items.filter(item => item.status === 'verifying').length
  const waiting = items.filter(item => ['waiting', 'failed'].includes(item.status)).length
  const goal = options && delegationGoal(repository, caseId)
  const plan = options && goal ? revalidationHandoff(repository, caseId, items) : undefined
  const unassigned = plan ? unassignedHandoffReviews(plan, activeReviewHandoffs(repository, revisions, goal!.index).flatMap(item => item.targets)) : []
  const mandateId = (repository.latest(caseId, caseId)?.value as { mandateId?: string } | undefined)?.mandateId
  const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${e(value)}">`
  const handoff = options?.blocked ? '<p role="status">' + e(options.blocked) + '</p>'
    : options && goal && mandateId && unassigned.length ? '<form method="post" action="' + REVALIDATION_HANDOFF + '">' + hidden('token', options.token) + hidden('caseId', caseId) +
      hidden('digest', domainDigest([goal.revision.id, mandateId, unassigned])) + '<p>主 Agent 将安排 ' + unassigned.length +
      ' 项尚未交办的定向复核，使用已授权的材料和预算。进度在这里查看，需要你补充的信息会汇总到对话中。</p>' +
      '<button type="submit">交给主 Agent 复核</button></form>'
    : plan && plan.targets.length ? '<p role="status">' + plan.targets.length + ' 项已交给主 Agent，等待安排复核。</p>' : ''
  const skills = items.filter(item => item.kind === 'skill_candidate').length
  return '<article id="change-impact"><h2>成果复核</h2><p>' + items.length + ' 项尚未完成复核' +
    (inProgress ? ' · ' + inProgress + ' 项复核中或已排队' : '') + (verifying ? ' · ' + verifying + ' 项等待独立核验' : '') +
    (waiting ? ' · ' + waiting + ' 项有待补充或处理的原因' : '') + (skills ? ' · ' + skills + ' 项关联 Skill' : '') + '</p>' + handoff +
    '<details><summary>查看受影响条目及原文</summary><div class="coverage-gap-scroll" role="region" aria-label="受影响结果列表" tabindex="0">' + items.map(item => {
      const owner = item.kind === 'artifact' ? revisions.findLast(revision => revision.kind === 'candidate' &&
        (revision.value as { componentRevisionIds?: string[] }).componentRevisionIds?.includes(item.revisionId)) : undefined
      const target = item.kind === 'candidate' || owner ? viewUrl(caseId, 'results', { result: owner?.id ?? item.revisionId, fromReview: '1' }) + '#output'
        : item.kind === 'skill_candidate' ? viewUrl(caseId, 'skills', { candidate: item.revisionId, fromReview: '1' }) + '#skill-reader'
          : viewUrl(caseId, 'work', { selected: item.revisionId, fromReview: '1' }) + (item.kind === 'knowledge' ? '#knowledge-detail' : '#work-record')
      return '<section class="wb-revalidation-item"><h3><span class="tag">' + e(item.label) + ' · r' + item.revision + '</span> ' + e(item.title) + '</h3>' +
        '<p><span class="tag">' + e(item.statusLabel) + '</span> ' + e(item.statusReason) + '</p>' +
        '<p>' + e(item.reasons.join('；')) + '</p>' +
        (item.kind === 'skill_candidate' ? '<p class="muted">先复核业务依据，再重新编制 Skill、核验和评测；旧 Skill 不会自动恢复发布。</p>' : '') +
        '<div class="wb-actions">' + (['queued', 'running', 'verifying'].includes(item.status) || item.resultRevisionId
          ? '<a class="button secondary" href="' + e(viewUrl(caseId, 'progress')) + '">查看复核进度 →</a>' : '') +
        '<a class="button secondary" href="' + e(target) + '">查看原结果与依据</a></div>' +
        (item.resultRevisionId ? '<p><a class="button secondary" href="' + e(viewUrl(caseId, 'results', { result: item.resultRevisionId, fromReview: '1' }) + '#output') + '">查看本次复核候选与核验依据 →</a></p>' : '') +
        (!repository.readOnly() && item.kind !== 'skill_candidate' && (item.retry || !['queued', 'running', 'verifying'].includes(item.status) && !item.resultRevisionId)
          ? '<details><summary>单项操作</summary>' + (item.retry
          ? '<a class="button" href="' + e(viewUrl(caseId, 'work', { recheck: item.retry.revisionId }) + '#work-revalidation') +
            '">按当前修订继续复核 · r' + e(item.retry.revision) + ' →</a>'
          : '<a class="button secondary" href="' + e(viewUrl(caseId, 'work', { recheck: item.revisionId }) + '#work-revalidation') + '">准备复核此项 →</a>') + '</details>' : '') +
        '<details><summary>变化来源与依赖路径</summary>' + item.paths.map(path => {
          const acquisition = observationAcquisition(repository.revision(path.causeId))
          const originals = acquisition?.materialRevisionIds.flatMap(id => {
            const source = repository.revision(id)
            if (source?.caseId !== caseId || source.kind !== 'material') return []
            const material = source.value as Material
            return ['<li><a href="' + e(viewUrl(caseId, 'materials', { source: source.id })) + '#material-preview">' + e(material.title) + '</a></li>']
          })
          return '<p>变化来源：' + e(acquisition ? '飞书新材料' : path.cause) + '</p>' +
            (originals?.length ? '<ul aria-label="本次变更原件">' + originals.join('') + '</ul>' : '') +
            '<p class="meta">修订依赖路径：' + e(path.steps.join(' → ')) + '</p>'
        }).join('') +
        '<p class="meta">目标修订：' + e(item.revisionId) + '</p></details></section>'
    }).join('') + '</div><a class="button secondary" download="deeptacit-impact.json" href="/tacit/api/impact?case=' + e(encodeURIComponent(caseId)) + '">下载完整影响及依赖记录（JSON）</a></details>' +
    '<div class="wb-actions wb-review-actions"><form method="get" action="/tacit/workbench#change-impact" data-tacit-refresh-progress>' +
    hidden('case', caseId) + hidden('view', 'results') + '<button class="secondary" type="submit">刷新复核进度</button></form>' +
    (waiting ? '<a class="button secondary" href="' + e(viewUrl(caseId, 'questions')) + '#necessary-questions">查看需要补充的问题 →</a>' : '') + '</div></article>'
}
