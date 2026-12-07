import { uiIcon } from '../domain/conversation-icons.ts'
import { delegationGoal } from '../domain/delegation.ts'
import { skillQualification } from './qualification.ts'
/** Prominent read-only downloads, pinned to exact latest candidate revisions. */
import type { DomainRepository } from '../domain/repository.ts'
import { revisionChanges } from '../domain/impact.ts'
import { escape as e } from '../page.ts'
import { workbenchSkillTrialTarget } from '../platform-navigation.ts'
import type { SkillCandidate, SkillSpec } from './contracts.ts'

export function skillDownloads(repository: DomainRepository, caseId: string): string {
  const latest = new Map(repository.revisions(caseId).map(item => [item.objectId, item]))
  const candidates = [...latest.values()].filter(item => item.kind === 'skill_candidate').reverse()
  if (!candidates.length) return ''
  const records = '/tacit/workbench?' + new URLSearchParams({ case: caseId, view: 'advanced' }) + '#skill-draft-history'
  return '<section class="wb-skill-downloads" aria-label="技能下载"><h2>技能下载</h2><p class="meta"><a class="button secondary" href="/tacit/workbench?' + e(new URLSearchParams({ case: caseId, view: 'skills', skillScope: 'all' })) + '#skill-reader">查看全部技能图谱 →</a></p>' + candidates.map(item => {
    const candidate = item.value as SkillCandidate, specRevision = typeof candidate.specRevisionId === 'string' ? repository.revision(candidate.specRevisionId) : undefined
    const spec = specRevision?.caseId === caseId && specRevision.kind === 'skill_spec' ? (specRevision.value as { spec?: SkillSpec }).spec : undefined
    const pack = candidate.schema === 'deeptacit.skill-candidate.v2' && candidate.outputDigest
    const url = '/tacit/api/skills/' + (pack ? 'output' : 'draft') + '.tar.gz?' + new URLSearchParams({ case: caseId, candidate: item.id })
    const changed = revisionChanges(repository, caseId, item.id).length > 0
    return '<div class="wb-skill-download-row"><div><strong>' + e(spec?.title ?? item.objectId.replace(/^skill-candidate-/, '')) + '</strong>' +
      '<p class="meta">最新草案 · 第 ' + item.revision + ' 版 · ' + (pack && candidate.outputMode === 'pack' ? '路由与业务 Skill 包' : '单个 Skill 包') + '</p>' +
      (changed ? '<p class="meta">依据已变化，待复核；下载保留版本仅供核读和隔离试用。</p>' : '') + '</div>' +
      '<div class="wb-actions"><a class="button secondary" href="/tacit/workbench?' + e(new URLSearchParams({ case: caseId, view: 'skills', candidate: item.id })) + '#skill-reader">查看内容与缺口</a>' +
      '<a class="button" download href="' + e(url) + '" aria-label="' + e('下载 ' + (spec?.title ?? item.objectId) + ' 第 ' + item.revision + ' 版 Skill 草案包') + '">下载 Skill 包</a></div></div>'
  }).join('') + '<p class="meta">.tar.gz 格式，包含 SKILL.md、规则与证据文件。草案仅供隔离试用，下载不代表核验或发布通过。' +
    '<a class="button secondary" href="' + e(records) + '">查看核验与历史版本 →</a></p></section>'
}

/** Exact current candidate cards; trial eligibility is never inferred from file availability. */
export function skillResultCards(repository: DomainRepository, caseId: string): string {
  const revisions = repository.revisions(caseId), goal = delegationGoal(repository, caseId)
  const candidates = [...new Map(revisions.map(item => [item.objectId, item])).values()].filter(item => item.kind === 'skill_candidate').reverse()
  const cards = candidates.map(item => {
    const candidate = item.value as SkillCandidate, specRevision = typeof candidate.specRevisionId === 'string' ? repository.revision(candidate.specRevisionId) : undefined
    const spec = specRevision?.caseId === caseId && specRevision.kind === 'skill_spec' ? (specRevision.value as { spec?: SkillSpec }).spec : undefined
    const changed = revisionChanges(repository, caseId, item.id).length > 0
    let trial = false
    if (!changed && candidate.schema === 'deeptacit.skill-candidate.v2') {
      try { const q = skillQualification(repository, caseId, item.id); trial = q.realModelEvidence && q.capabilities.some(value => value.restrictedTrial) } catch { /* Malformed historical candidates retain download/read access, never trial claims. */ }
    }
    const title = spec?.title ?? item.objectId.replace(/^skill-candidate-/, ''), pack = candidate.schema === 'deeptacit.skill-candidate.v2' && candidate.outputDigest
    const read = '/tacit/workbench?' + new URLSearchParams({ case: caseId, view: 'skills', candidate: item.id }) + '#skill-reader'
    const url = '/tacit/api/skills/' + (pack ? 'output' : 'draft') + '.tar.gz?' + new URLSearchParams({ case: caseId, candidate: item.id })
    const history = '/tacit/workbench?' + new URLSearchParams({ case: caseId, view: 'advanced' }) + '#skill-draft-history'
    return '<article class="dt-result-card skill-card"><div class="dt-skill-cover skill-cover"><div class="dt-skill-symbol cover-icon">' + uiIcon('skill') + '</div><span class="version-tag">v' + item.revision + ' · 当前版本</span>' +
      '<h3>' + e(title) + '</h3>' + (spec ? '<p>' + e(spec.description.slice(0, 100) + (spec.description.length > 100 ? '…' : '')) + '</p>' : '') + '</div><div class="dt-skill-body skill-body">' +
      '<div class="skill-state"><span class="tag ' + (trial ? 'verified' : 'limited') + '">' + (changed ? '依据待复核' : trial ? '部分能力可试用' : '草案 · 待核验') + '</span><span class="tag neutral">核验与发布单独记录</span><span class="plain-version">v' + item.revision + '</span></div><div class="mini-label">能力范围</div>' +
      (spec?.steps.length ? '<div class="capability-list">' + spec.steps.slice(0, 6).map((step, index) => '<div class="capability-item"><span>' + String(index + 1).padStart(2, '0') + '</span>' + e(step.instruction.slice(0, 60)) + (step.instruction.length > 60 ? '…' : '') + '</div>').join('') + '</div>' : '') +
      (spec ? '<div class="skill-use"><strong>适用：</strong>' + e(spec.appliesTo.join('；').slice(0, 160)) + '</div>' : '') +
      '<div class="skill-validation"><span>' + (trial ? '部分能力具备试用资格' : '核验与试用分别记录') + '</span></div><div class="dt-result-actions skill-actions">' +
      '<a class="button primary" data-tacit-drawer="技能试用" href="' + e(workbenchSkillTrialTarget(caseId, item.id)) + '">' + uiIcon('play') + '试用</a><a class="button" data-tacit-drawer="技能内容与试用" href="' + e(read) + '">查看内容</a><a class="button" download href="' + e(url) + '" aria-label="' + e('下载 ' + title + ' 第 ' + item.revision + ' 版 Skill 包') + '">' + uiIcon('download') + '下载</a></div>' +
      '<div class="skill-bottom-actions"><a class="button secondary" data-tacit-drawer="核验与历史版本" href="' + e(history) + '">依据与版本' + uiIcon('chevron') + '</a><a class="button secondary" data-tacit-drawer="审阅并发布 Skill" href="' + e(history) + '">审阅并发布' + uiIcon('arrow') + '</a></div></div></article>'

  })
  const current = cards.filter((_, i) => !goal || revisions.indexOf(candidates[i]!) >= goal.index).join('')
  const historical = cards.filter((_, i) => goal && revisions.indexOf(candidates[i]!) < goal.index).join('')
  const historicalCount = candidates.filter(item => goal && revisions.indexOf(item) < goal.index).length
  return current + (historical ? '<details class="dt-historical-skills"><summary>此前目标的 Skill · ' + historicalCount + '</summary>' + historical + '</details>' : '')
}
