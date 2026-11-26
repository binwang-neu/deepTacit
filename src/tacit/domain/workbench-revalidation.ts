/** Human-readable impact guidance using the same exact-revision projection as command admission. */
import { escape as e } from '../page.ts'
import type { DomainRepository } from './repository.ts'
import { revalidationItems } from './revalidation.ts'
import { viewUrl } from './workbench-view.ts'
import { observationAcquisition } from './observations.ts'
import type { Material } from '../execution/types.ts'

export function revalidationSection(repository: DomainRepository, caseId: string) {
  const items = revalidationItems(repository, caseId)
  const revisions = repository.revisions(caseId)
  if (!items.length) return ''
  const inProgress = items.filter(item => ['queued', 'running', 'verifying'].includes(item.status)).length
  const waiting = items.filter(item => ['waiting', 'failed'].includes(item.status)).length
  return '<article id="change-impact"><h2>哪些结果需要复核？</h2><p>' + items.length + ' 项尚未完成复核' +
    (inProgress ? '，其中 ' + inProgress + ' 项已提交或处理中' : '') + (waiting ? '，' + waiting + ' 项等待处理' : '') +
    '。计数在新修订通过独立核验后减少；点击提交只发起工作。旧版本及失效记录保留，Skill 仍需另走发布门禁。</p>' +
    '<p class="muted">先查看变化原因与原文，再选择需要处理的条目。准备复核不会调用 AI；确认提交后才会交由调查者修订并独立核验。不需要再次提交整个资料目录。</p>' +
    '<div class="coverage-gap-scroll" role="region" aria-label="受影响结果列表" tabindex="0">' + items.map(item => {
      const owner = item.kind === 'artifact' ? revisions.findLast(revision => revision.kind === 'candidate' &&
        (revision.value as { componentRevisionIds?: string[] }).componentRevisionIds?.includes(item.revisionId)) : undefined
      const target = item.kind === 'candidate' || owner ? viewUrl(caseId, 'results', { result: owner?.id ?? item.revisionId }) + '#output'
        : item.kind === 'skill_candidate' ? viewUrl(caseId, 'skills', { candidate: item.revisionId }) + '#skill-reader'
          : viewUrl(caseId, 'work', { selected: item.revisionId }) + '#work-context'
      return '<section class="wb-revalidation-item"><h3><span class="tag">' + e(item.label) + ' · r' + item.revision + '</span> ' + e(item.title) + '</h3>' +
        '<p><span class="tag">' + e(item.statusLabel) + '</span> ' + e(item.statusReason) + '</p>' +
        '<p>' + e(item.reasons.join('；')) + '</p>' +
        (item.kind === 'skill_candidate' ? '<p class="muted">先复核业务依据，再重新编制 Skill、核验和评测；旧 Skill 不会自动恢复发布。</p>' : '') +
        '<div class="wb-actions">' + (item.kind === 'skill_candidate' ? '' : ['queued', 'running', 'verifying'].includes(item.status) || item.resultRevisionId
          ? '<a class="button secondary" href="' + e(viewUrl(caseId, 'progress')) + '">查看复核进度 →</a>'
          : '<a class="button secondary" href="' + e(viewUrl(caseId, 'work', { recheck: item.revisionId }) + '#work-revalidation') + '">准备复核此项 →</a>') +
        '<a href="' + e(target) + '">查看原结果与依据</a></div>' +
        (item.resultRevisionId ? '<p><a href="' + e(viewUrl(caseId, 'results', { result: item.resultRevisionId }) + '#output') + '">查看本次复核候选与核验依据 →</a></p>' : '') +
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
    }).join('') + '</div><p><a href="' + e(viewUrl(caseId, 'questions')) + '">缺少业务事实？先补充必要信息 →</a></p>' +
    '<a download="deeptacit-impact.json" href="/tacit/api/impact?case=' + e(encodeURIComponent(caseId)) + '">下载完整影响及依赖记录（JSON）</a></article>'
}
