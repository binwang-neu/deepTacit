import { allSkillGraphView, skillGraph, skillGraphView } from './graph.ts'
import { skillQualification } from './qualification.ts'
import { qualificationSummary, skillTrialForms } from './qualification-view.ts'
/** Read-only inspection of exact, digest-checked Skill packages; no model or publication side effects. */
import type { DomainRepository } from '../domain/repository.ts'
import { revisionChanges } from '../domain/impact.ts'
import { currentDelegation } from '../domain/delegation.ts'
import { escape as e } from '../page.ts'
import { workbenchSkillTrialTarget } from '../platform-navigation.ts'
import { readSkillBundle, readSkillOutput } from './service.ts'
import { skillEvaluationReport } from './evaluation.ts'
import type { SkillSpec, SkillCandidate } from './contracts.ts'

export function skillPreview(repository: DomainRepository, stateDir: string, caseId: string, params: URLSearchParams, token?: string): string {
  const revisions = repository.revisions(caseId), candidates = revisions.filter(item => item.kind === 'skill_candidate').reverse()
  const requested = params.get('candidate'), candidate = requested ? candidates.find(item => item.id === requested) : candidates[0]
  const url = (extra: Record<string, string>) => '/tacit/workbench?' + new URLSearchParams({ case: caseId, view: 'skills', skillScope: 'single', ...extra }) + '#skill-reader'
  if (!candidate) {
    if (requested) throw new Error('本事项未找到该技能草案版本')
    if (currentDelegation(repository, caseId)) return '<article id="skill-reader"><h2>技能内容</h2><p>本次委托的 Skill 尚未生成，委托目标仍未完成。已完成的调查或缺口报告不会代替技能交付。</p><p>系统会在当前授权范围内衔接调查、编制、独立核验和试用；具体活动或等待原因见当前工作，无需手动填写编制配置。</p><a class="button secondary" data-tacit-drawer="当前工作" href="/tacit/workbench?' + e(new URLSearchParams({ case: caseId, view: 'progress' })) + '">查看当前工作与等待原因 →</a></article>'
    return '<article id="skill-reader"><h2>技能内容</h2><p>尚未生成 Skill。编制时可选择依据并提交目标。</p><a class="button secondary" href="/tacit/workbench?' + e(new URLSearchParams({ case: caseId, view: 'work' })) + '#work-skills">前往编制 Skill →</a></article>'
  }
  if (params.get('skillScope') === 'all' || !requested && !params.has('package') && !params.has('file') && params.get('skillScope') !== 'single')
    return allSkillGraphView(repository, stateDir, caseId, params)
  const value = candidate.value as SkillCandidate, router = readSkillBundle(repository, stateDir, caseId, candidate.id)
  const base = { candidate: candidate.id }
  const spec = (repository.revision(value.specRevisionId)?.value as { spec?: SkillSpec })?.spec
  const qualification = spec?.schema === 'deeptacit.skill-spec.v3' ? skillQualification(repository, caseId, candidate.id) : undefined
  const latest = repository.latest(caseId, candidate.objectId)
  const current = latest?.id === candidate.id
  const stale = revisionChanges(repository, caseId, candidate.id).length > 0
  if (params.get('skillAction') === 'trial') {
    const unavailable = !current ? '这是历史版本，请打开该 Skill 的当前版本试用。'
      : stale ? '此版本的依据已变化，请先复核。'
      : repository.readOnly() ? '当前工作台为只读，无法提交试用。'
      : !token ? '当前账号没有提交试用的权限。'
      : !spec ? '该版本缺少技能规格，无法提交试用。' : ''
    return '<article id="skill-trial"><h2>' + e(router.manifest.title) + '</h2><p class="meta">第 ' + candidate.revision + ' 版</p>' +
      (unavailable ? '<p class="notice">' + e(unavailable) + '</p><a class="button secondary" data-tacit-drawer="技能与依据" href="' +
        e(url({ candidate: latest?.id ?? candidate.id })) + '">' + (current ? '查看内容与依据' : '查看当前版本') + '</a>'
        : skillTrialForms(repository, caseId, candidate, token!, qualification, spec, true)) + '</article>'
  }
  const modern = value.schema === 'deeptacit.skill-candidate.v2' && !!value.outputDigest
  const output = modern ? readSkillOutput(repository, stateDir, caseId, candidate.id) : undefined
  const packages = [{ bundle: router, role: output?.mode === 'pack' ? '路由 Skill' : '主 Skill' },
    ...(output?.standalones ?? []).map(bundle => ({ bundle, role: '业务 Skill 草案' })),
    ...(output?.standaloneDrafts ?? []).map(item => ({ bundle: item.bundle, role: '业务 Skill 草案（晋级未通过）' }))]
  const selectedPackage = params.get('package'), selected = selectedPackage ? packages.find(item => item.bundle.manifest.name === selectedPackage) : packages[0]!
  if (!selected) throw new Error('该技能包中没有指定的 Skill')
  const filePath = params.get('file') ?? 'SKILL.md', file = selected.bundle.files.find(item => item.path === filePath)
  if (!file) throw new Error('该 Skill 的文件清单中没有指定文件')
  const resourceBase = { ...base, package: selected.bundle.manifest.name }
  const check = revisions.filter(item => item.kind === 'skill_check' && (item.value as { candidateRevisionId: string }).candidateRevisionId === candidate.id).at(-1)
  const checkValue = check?.value as { status: string; bundleDigest: string; checks: { ruleId: string; verdict: string; rationale: string; gaps: string[] }[];
    procedureChecks?: { targetId: string; verdict: string; rationale: string; gaps: string[] }[];
    gapChecks?: { questionId: string; verdict: string; rationale: string }[] } | undefined
  const checks = checkValue?.bundleDigest === value.bundleDigest ? [...checkValue.checks.map(item => ({ ...item, label: item.ruleId })),
    ...(checkValue.procedureChecks ?? []).map(item => ({ ...item, label: item.targetId })),
    ...(checkValue.gapChecks ?? []).map(item => ({ ...item, label: '缺口范围 / ' + item.questionId, gaps: [] as string[] }))] : []
  const gaps = checks.filter(item => item.verdict !== 'supported')
  const evaluation = skillEvaluationReport(repository, caseId).suites.filter(item => item.candidateRevisionId === candidate.id).at(-1)
  const registry = [...new Map(revisions.filter(item => item.kind === 'skill_registry_entry').map(item => [item.objectId, item])).values()]
    .find(item => (item.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id)
  const active = !!registry && !stale && revisionChanges(repository, caseId, registry.id).length === 0
  const management = '/tacit/workbench?' + new URLSearchParams({ case: caseId, view: 'advanced' }) + '#skill-draft-history'
  const download = '/tacit/api/skills/' + (modern ? 'output' : 'draft') + '.tar.gz?' + new URLSearchParams({ case: caseId, candidate: candidate.id })
  const fileSection = '<h3 id="skill-files">' + e(selected.bundle.manifest.title) + '</h3><p class="meta">' + e(selected.role) + ' · ' + selected.bundle.files.length + ' 个文件</p>' +
    '<details><summary>选择包内文件：' + e(file.path) + '</summary><nav class="wb-skill-files" aria-label="包内文件">' + selected.bundle.files.map(item => '<a href="' + e(url({ ...resourceBase, file: item.path })) + '"' + (item.path === file.path ? ' aria-current="page"' : '') + '>' + e(item.path) + '</a>').join('') + '</nav></details>' +
    '<p class="meta">正在预览：' + e(file.path) + '（导出包原文）</p><pre class="report-text wb-skill-file">' + e(file.content) + '</pre><div class="wb-actions"><a class="button" download href="' + e(download) + '">下载该版本完整 Skill 包</a></div></article>'
  const html = '<article id="skill-reader"><h2>技能图谱 <span class="meta">Skill Graph</span></h2><p>浏览技能、能力、规则与原始依据的关系，点击节点或连线核读详情。浏览、切换版本和下载不会调用 AI，也不会安装或发布 Skill。</p><p><b>当前范围：单个技能版本</b>，显示下方所选技能及其内部依据。</p><div class="wb-actions"><a class="button secondary" href="' + e(url({ skillScope: 'all' })) + '">← 查看本事项全部技能</a><a class="button secondary" href="#skill-graph">浏览当前技能</a><a class="button secondary" href="#skill-files">阅读与下载文件 ↓</a></div>' +
    '<div class="wb-skill-versions" aria-label="技能版本">' + candidates.map(item => '<a href="' + e(url({ candidate: item.id })) + '"' + (item.id === candidate.id ? ' aria-current="page"' : '') + '>' + e(item.objectId.replace(/^skill-candidate-/, '')) + ' · 第 ' + item.revision + ' 版</a>').join('') + '</div>' +
    '<h3>' + e(router.manifest.title) + ' · 第 ' + candidate.revision + ' 版</h3><p>' + (current ? '最新草案' : '历史草案，仅用于核读与追溯') + (stale ? ' · 依据已变化，需复核' : '') + ' · 包含 ' + packages.length + ' 个 Skill</p>' +
    '<nav class="wb-skill-packages" aria-label="包内 Skill">' + packages.map(item => '<a href="' + e(url({ ...base, package: item.bundle.manifest.name })) + '"' + (item === selected ? ' aria-current="page"' : '') + '>' + e(item.role + ' · ' + item.bundle.manifest.title) + '</a>').join('') + '</nav>' +
    skillGraphView(skillGraph(repository, caseId, candidate, selected.bundle, output), caseId, candidate.id, selected.bundle.manifest.name, params) +
    '<section class="wb-skill-readiness" aria-label="该版本的核验与发布记录"><h3>这个版本还缺什么？</h3>' +
    '<p><b>独立规则与规程核验：</b>' + (!check ? '尚无该版本的核验结果' : checkValue?.bundleDigest !== value.bundleDigest ? '核验记录的包摘要不匹配，不能用于该版本' :
      '已记录 ' + checks.filter(item => item.verdict === 'supported').length + '/' + checks.length + ' 项支持，' + gaps.length + ' 项存在缺口或反证' + (revisionChanges(repository, caseId, check.id).length ? '；核验依据已变化，需复核' : '')) + '。</p>' +
    '<p><b>行为评测：</b>' + (evaluation ? evaluation.pairs.filter(item => item.scores).length + '/' + evaluation.pairs.length + ' 组已评分；' + (evaluation.thresholdsPassed && evaluation.realModelEvidence && evaluation.status === 'model_evaluated' ? '该评测记录达到模型评测门槛' : '尚未通过完整门槛') : '尚无该版本的冻结行为评测；单次试用不等于评测通过') + '。</p>' +
    '<p><b>正式发布：</b>' + (active ? '已记录该候选的当前发布；此处预览和下载仍为编制草案，正式装载由 Registry 管理' : registry ? '保留历史发布，当前依据需复核，不能作为现行有效版本' : '尚无该版本的发布记录，不能当作已批准流程') + '。</p>' +
    '<p><b>下一步：</b>' + (stale || !current ? '先核对变更与当前依据，再处理最新草案。' : qualification ? '按下方逐能力资格选择试用；待调查问题先串联现有材料，运行时缺口在进入相关路径时补充。正式发布另需完整验收与人工批准。' : gaps.length ? '先补充下列缺口对应的原始依据，更新受影响规程，再独立核验。' : !check ? '先申请独立规则与规程核验。' : '继续核对完整行为评测、业务实例与人工批准门禁。') +
    '<a class="button secondary" href="' + e(management) + '">前往核验、试用与版本记录 →</a></p>' +
    '<div id="skill-trial">' + (qualification && spec ? qualificationSummary(qualification, spec) + (token && current && !stale ? skillTrialForms(repository, caseId, candidate, token, qualification, spec) : '') : '') + '</div>' +
    (gaps.length ? '<details><summary>查看逐项核验缺口（' + gaps.length + ' 项）</summary><div class="coverage-gap-scroll">' + gaps.map(item => '<section><b>' + e(item.label) + '</b><p>' + e(item.verdict === 'contradicted' ? '存在反证' : '证据不足') + '：' + e(item.rationale) + '</p>' + item.gaps.map(gap => '<p class="meta">需核对：' + e(gap) + '</p>').join('') + '</section>').join('') + '</div></details>' : '') +
    (evaluation ? '<details><summary>查看行为评测阻断项</summary>' + evaluation.blockers.map(reason => '<p>' + e(reason) + '</p>').join('') + '</details>' : '') + '</section>' +
    fileSection + '</article>'
  if (params.get('panel') === '1') return '<article id="skill-reader"><h2>' + e(selected.bundle.manifest.title) + '</h2><p class="meta">第 ' + candidate.revision + ' 版 · ' + (stale ? '依据已变化，待复核' : active ? '系统记录已发布；业务批准另行核对' : '草案，核验和发布分别记录') + '</p><div class="wb-actions"><a class="button secondary" href="#skill-files">阅读文件</a><a class="button secondary" data-tacit-drawer="技能试用" href="' + e(workbenchSkillTrialTarget(caseId, candidate.id)) + '">前往试用 →</a></div>' + fileSection + '<details><summary>技能图谱、试用资格与核验记录</summary>' + html.replace(/^<article[^>]*>/, '').replace(/<\/article>$/, '').replace(fileSection, '') + '</details></article>'
  return html
}
