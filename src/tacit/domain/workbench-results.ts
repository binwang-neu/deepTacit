import { enterpriseSourceReadable } from './enterprise-grants.ts'
import { knowledgeLifecycle } from './knowledge-lifecycle.ts'
import { randomUUID } from 'node:crypto'
import { uiIcon } from './conversation-icons.ts'
import { guitarResults } from '../media/delivery.ts'
import { currentDelegation } from './delegation.ts'
/** Readable result and evidence presentation; original revisions remain immutable. */
import { escape as e } from '../page.ts'
import { resultPack } from '../model.ts'
import type { DomainRepository } from './repository.ts'
import type { DomainWorkspace } from './workspace.ts'
import { caseOutcomes } from './outcomes.ts'
import type { DomainRevision } from './contracts.ts'
import { caseQuestions, type QuestionView } from './questions.ts'
import { workbenchQuestion } from './workbench-questions.ts'
import type { Citation, Output, Material } from '../execution/types.ts'
import { viewUrl } from './workbench-view.ts'
import { revisionDependencies } from './impact.ts'
import { knowledgeKindLabel } from '../knowledge-labels.ts'
import type { KnowledgeDecisionTable, KnowledgeDecisionTables } from './knowledge-decision-tables.ts'

const knowledgeStates = { changed: '依据变化 · 需复核', verified: '已核验', contradicted: '存在反证', partial: '局部待补充', pending: '待核验' }
const applicationStates = { changed: '依据有变化，判断待复核', verified: '判断已独立核验', contradicted: '判断存在反证', partial: '判断局部待补充', pending: '判断待核验' }
const scenarioLabels = { normal: '常规情况', exception: '例外情况', missing_input: '缺少输入' }
const hasComponent = (candidate: DomainRevision | undefined, revisionId: string) =>
  (candidate?.value as { componentRevisionIds?: string[] } | undefined)?.componentRevisionIds?.includes(revisionId)

function useKnowledgePrompt(item: Output['knowledge'][number], revisionId: string) {
  const application = item.discovery?.application
  const instruction = application
    ? '请用「' + application.question + '」帮助我判断当前情况。先核对最新适用范围、分支依据和核验状态，再说明匹配的条件、判断和下一步。缺少关键输入时，具体说明要补什么。'
    : '请基于「' + item.title + '」帮助我处理以下工作。先核对该知识的适用范围、证据和当前状态。'
  return instruction + '\n引用知识修订：' + revisionId + '\n我的目标：'
}

function knowledgeVerification(repository: DomainRepository, outcomes: ReturnType<typeof caseOutcomes>['items'], revisionId: string, key: string) {
  const owner = outcomes.findLast(outcome => hasComponent(repository.revision(outcome.candidateRevisionId), revisionId))
  const check = owner?.verification.independent ? owner.verification.checks.find(check => check.group === 'knowledge' && check.key === key) : undefined
  const state: keyof typeof knowledgeStates = owner?.needsRevalidation ? 'changed' : check?.verdict === 'supported' ? 'verified' : check?.verdict === 'contradicted' ? 'contradicted' : check?.verdict === 'insufficient' ? 'partial' : 'pending'
  return { state, check }
}

function supplementState(revisionId: string, item: Output['knowledge'][number], state: keyof typeof knowledgeStates, caseQuestions: QuestionView[]) {
  const questions = caseQuestions.filter(question => question.value.findingKeys?.includes(item.key) &&
    question.candidates.some(candidate => hasComponent(candidate, revisionId)))
  const openQuestions = item.discovery?.openQuestions ?? []
  const needsSupplement = questions.some(question => question.status !== 'answer_supplied') ||
    state === 'partial' || (state === 'pending' || state === 'changed') && openQuestions.length > 0
  return { needsSupplement, questions, openQuestions }
}

function knowledgeSupplement(repository: DomainRepository, caseId: string, revision: DomainRevision, item: Output['knowledge'][number], answerToken?: string, canUseConversation = false): string {
  const { state, check } = knowledgeVerification(repository, caseOutcomes(repository, caseId).items, revision.id, item.key)
  const { needsSupplement, questions, openQuestions } = supplementState(revision.id, item, state, caseQuestions(repository, caseId))
  if (!needsSupplement && !(state === 'changed' && questions.length)) return ''

  const reason = state === 'partial' ? check?.reasoning : undefined
  const gaps = questions.length ? [] : openQuestions.length ? openQuestions : reason ? [] : [item.uncertainty]
  const expectedRevision = repository.latest(caseId, caseId)?.revision ?? 0
  const canAnswer = !!answerToken && expectedRevision > 0
  const questionForms = questions.map(question => workbenchQuestion(question, { caseId, expectedRevision,
    token: canAnswer ? answerToken : undefined, knowledgeRevisionId: revision.id })).join('')
  const prompt = '请核对以下补充是否能解决「' + item.title + '」的证据缺口。\n引用知识修订：' + revision.id + '\n' +
    (reason || gaps.length ? '待核实：' + [reason, ...gaps].filter(Boolean).join('；').slice(0, 2000) + '\n' : '') + '我的补充：'
  return '<section id="knowledge-supplement" class="dt-knowledge-supplement" aria-labelledby="knowledge-supplement-title"><h3 id="knowledge-supplement-title">需要补充的信息</h3>' +
    (reason ? '<p>' + e(reason) + '</p>' : '') +
    (gaps.length ? '<ul>' + gaps.map(gap => '<li>' + e(gap) + '</li>').join('') + '</ul>' : '') +
    (questionForms ? (canAnswer ? '<p class="muted">补充将作为材料保存，供后续复核。</p>' : '') + questionForms
      : canUseConversation ? '<button type="button" class="button secondary" data-tacit-use-knowledge="' + e(prompt) + '" data-tacit-supplement-in-chat>在对话中补充</button>' : '') + '</section>'
}

/** A card opens only its exact knowledge record, without loading investigation or Skill authoring forms. */
export function workbenchKnowledgeDetail(repository: DomainRepository, caseId: string, selected: string, token?: string, managementToken?: string, answerToken?: string, decisionTable?: KnowledgeDecisionTable): string | undefined {
  const revision = repository.revision(selected)
  if (!revision || revision.caseId !== caseId || revision.kind !== 'knowledge') return
  const item = revision.value as Output['knowledge'][number], revisions = repository.revisions(caseId)
  const dependencies = revisionDependencies(revisions).filter(edge => edge.revisionId === revision.id)
    .map(edge => repository.revision(edge.dependsOn)).filter(source => source?.caseId === caseId && source.kind === 'material')
  const evidenceVersions = new Map(item.discovery?.evidenceVersions?.map(source => [source.sourceId, source.materialRevisionId]))
  const renderCitation = (citation: Citation, label: string, useBoundVersion = false) => {
    if (!enterpriseSourceReadable(repository, caseId, citation.sourceId)) return '<p class="notice">企业来源授权已撤销，原文暂不可查看。</p>'
    const fixedRevision = useBoundVersion ? evidenceVersions.get(citation.sourceId) : undefined
    const source = dependencies.find(source => source?.objectId === citation.sourceId && (!fixedRevision || source.id === fixedRevision))
    const material = source?.value as Material | undefined, region = material?.regions.find(region => region.id === citation.regionId)
    const exact = region?.text.includes(citation.quote)
    return '<blockquote><small>' + e(label) + ' · ' + e(material?.title ?? citation.sourceId) + ' · ' + e(region?.locator ?? citation.regionId) + '</small><p>' + e(citation.quote) + '</p>' +
      (source && exact ? '<a class="button secondary" target="_blank" rel="noopener" href="/tacit/api/material?' + e(new URLSearchParams({ case: caseId, revision: source.id })) + '">打开引用时的固定原件 ↗</a><details><summary>附近原文与版本</summary><p>' + e(region!.text.slice(Math.max(0, region!.text.indexOf(citation.quote) - 160), region!.text.indexOf(citation.quote) + citation.quote.length + 240)) + '</p><p class="meta">' + e(source.id) + '<br>SHA256：' + e(material!.hash) + '</p></details>' : '<p class="notice">未解析到引用时的确切材料版本；不能以当前原件替代。</p>') + '</blockquote>'
  }
  const citations = item.citations.map(citation => renderCitation(citation, '支持依据')).join('') +
    item.counterEvidence.map(citation => renderCitation(citation, '反证依据')).join('')
  const lifecycle = knowledgeLifecycle(repository, caseId, revision.objectId)
  const current = repository.latest(caseId, revision.objectId)?.id === revision.id
  const application = item.discovery?.application
  const table = current && lifecycle.state === 'active' && decisionTable?.revisionId === revision.id ? decisionTable : undefined
  const assuranceState = (application || table) && knowledgeVerification(repository, caseOutcomes(repository, caseId).items, revision.id, item.key).state
  const applicationStatus = (current ? '' : '历史修订 · ') + applicationStates[assuranceState || 'pending']
  const applicationView = application ? '<section id="knowledge-application" class="dt-knowledge-decision" aria-labelledby="knowledge-application-title">' +
    '<h3 id="knowledge-application-title">怎么判断</h3><p class="meta">' + e(applicationStatus) + '</p>' +
    '<table><caption>' + e(application.question) + '</caption><thead><tr><th scope="col">遇到什么情况</th><th scope="col">怎么判断</th><th scope="col">下一步</th></tr></thead><tbody>' +
    application.branches.map(branch => '<tr><th scope="row"><small>' + scenarioLabels[branch.kind] + '</small><p>' + e(branch.when) + '</p></th><td>' +
      e(branch.decision) + '</td><td>' + e(branch.next) + '<details><summary>查看判断依据</summary>' +
      branch.citations.map(citation => renderCitation(citation, '判断依据', true)).join('') + '</details></td></tr>').join('') + '</tbody></table>' +
    (managementToken && current && lifecycle.state === 'active'
      ? '<p><button type="button" class="button secondary" data-tacit-use-knowledge="' + e(useKnowledgePrompt(item, revision.id)) + '">在对话中核对适用性</button></p>' : '') + '</section>' : ''
  const title = table?.title ?? item.title
  const decision = table ? '<section class="dt-knowledge-decision" aria-label="判断表"><p>' + e(table.summary) + '</p>' +
    '<p class="meta">' + e(table.scope) + '</p><table><caption>判断表</caption><thead><tr><th scope="col">遇到什么情况</th><th scope="col">怎么判断</th><th scope="col">下一步</th></tr></thead><tbody>' +
    table.rows.map(row => '<tr><th scope="row">' + e(row.when) + '</th><td>' + e(row.judgment) + '</td><td>' + e(row.next) + '</td></tr>').join('') + '</tbody></table></section>' : ''
  const original = table ? '<details><summary>查看原知识表述</summary><p><strong>' + e(item.title) + '</strong></p><p>' + e(item.statement) + '</p></details>' : ''
  const rule = item.rule
  const field = (name: string, value: unknown) => '<input type="hidden" name="' + name + '" value="' + e(value) + '">'
  const verify = token ? '<section id="knowledge-verify" class="reader-section"><h3>快速验证</h3><form method="post" action="/tacit/work-graph/tasks">' + field('token', token) + field('key', randomUUID()) + field('caseId', caseId) + field('expectedRevision', repository.latest(caseId, caseId)?.revision ?? 0) + field('purpose', 'build_work_graph') + '<label>验证问题<textarea name="note" required maxlength="6000">' + e('验证知识「' + item.title + '」（' + revision.id + '）在当前业务条件下的适用性；检索已授权材料，核对支持与反例，仅修订受影响的判断。') + '</textarea></label><button type="submit" class="button primary">开始验证</button></form></section>' : ''
  const lifecycleLabels = { active: '当前知识', archived: '已归档', deleted: '已删除' }
  const canManage = !!(managementToken && current)
  const supplement = current && lifecycle.state === 'active' ? knowledgeSupplement(repository, caseId, revision, item, answerToken, canManage) : ''
  const manageButton = canManage ? '<button type="button" class="dt-knowledge-settings" popovertarget="knowledge-management" aria-haspopup="dialog" aria-label="管理知识" title="管理知识">' + uiIcon('settings') + '</button>' : ''
  const controls = canManage ? '<section class="dt-knowledge-management" id="knowledge-management" popover role="dialog" aria-labelledby="knowledge-management-title"><header class="dt-knowledge-management-header"><h3 id="knowledge-management-title">知识管理</h3><button type="button" class="dt-knowledge-settings" popovertarget="knowledge-management" popovertargetaction="hide" aria-label="关闭知识管理">' + uiIcon('close') + '</button></header><p class="dt-knowledge-management-subject">' + e(item.title) + '</p><p>归档后从当前列表收起；删除后可在“已删除”中恢复。原文、历史修订和已有成果引用保留。</p><div class="dt-knowledge-management-actions">' +
    (lifecycle.state === 'active' ? [['archive', '归档'], ['delete', '删除']] : lifecycle.state === 'archived' ? [['restore', '恢复到当前'], ['delete', '删除']] : [['restore', '恢复到当前']]).map(([action, label]) =>
      '<form method="post" action="/tacit/knowledge/manage" data-tacit-knowledge-manage>' + field('token', managementToken) + field('key', randomUUID()) + field('caseId', caseId) + field('knowledgeRevisionId', revision.id) + field('expectedRevision', lifecycle.revision) + field('action', action) + '<button type="submit" class="button secondary">' + label + '</button></form>').join('') + '</div><p role="status" data-knowledge-action-status></p></section>' : ''
  const assurance = assuranceState ? ' · ' + knowledgeStates[assuranceState] : ''
  return '<article class="dt-knowledge-detail" id="knowledge-detail" data-knowledge-object="' + e(revision.objectId) + '"><p class="eyebrow">' + lifecycleLabels[lifecycle.state] + ' · ' + knowledgeKindLabel(item.kind) + ' · r' + revision.revision + assurance + '</p><div class="dt-knowledge-detail-heading"><h2>' + e(title) + '</h2>' + manageButton + '</div>' + (canManage ? '<p role="status" class="meta" data-knowledge-save-result></p>' : '') + controls + (decision || '<p>' + e(item.statement) + '</p>') + applicationView + supplement + original + '<h3>适用范围</h3><p>' + e(Object.values(item.scope).filter(Boolean).join(' · ') || '尚未记录') + '</p><h3>限制与未知</h3><p>' + e(item.uncertainty) + '</p>' +
    (rule ? '<h3>具体操作</h3><p>' + e(rule.guidance) + '</p><dl><dt>适用条件</dt><dd>' + e(rule.conditions.join('；')) + '</dd><dt>必要输入</dt><dd>' + e(rule.requiredInputs.join('；')) + '</dd><dt>例外</dt><dd>' + e(rule.exceptions.join('；') || '未记录') + '</dd></dl>' : '') +
    '<h3>原文依据 · ' + (item.citations.length + item.counterEvidence.length) + '</h3>' + citations +
    (item.discovery ? '<details><summary>推导过程、反例与适用边界</summary><p>' + e(item.discovery.rationale) + '</p><h4>前提</h4>' +
      item.discovery.premises.map(premise => '<p>' + e(premise.statement) + '</p>').join('') +
      (item.discovery.alternatives.length ? '<h4>其他解释</h4>' + item.discovery.alternatives.map(alternative => '<p>' + e(alternative.explanation + '；' + alternative.distinction) + '</p>').join('') : '') +
      (item.discovery.counterexamples.length ? '<h4>发现的反例</h4>' + item.discovery.counterexamples.map(example => '<p>' + e(example.observation) + '</p>').join('') : '') +
      '<h4>检索记录</h4>' + item.discovery.search.map(search => '<p>' + e(search.query + ' · ' + search.outcome) + '</p>').join('') +
      '<h4>适用边界</h4>' + item.discovery.boundaries.map(boundary => '<p>' + e(boundary) + '</p>').join('') +
      (item.discovery.openQuestions.length ? '<h4>未解决项</h4>' + item.discovery.openQuestions.map(question => '<p>' + e(question) + '</p>').join('') : '') + '</details>' : '') +
    (lifecycle.state === 'active' ? verify : '') + '<details><summary>修订与追溯</summary><p class="meta">' + e(revision.id) + '<br>' + e(revision.at) + '</p></details></article>'
}
/** Cards bind to a current candidate and its exact verification, never to a title or an older revision. */
export function workbenchKnowledge(repository: DomainRepository, caseId: string, decisionTables?: KnowledgeDecisionTables): { html: string; count: number } {
  const revisions = repository.revisions(caseId, 'knowledge')
  const byObject = new Map(revisions.map(revision => [revision.objectId, revision]))
  const latest = revisions.reverse().filter(revision => byObject.get(revision.objectId) === revision)
  const outcomes = caseOutcomes(repository, caseId).items
  const questions = caseQuestions(repository, caseId)
  const cards = latest.map(revision => {
      const item = revision.value as Output['knowledge'][number]
      const kindLabel = knowledgeKindLabel(item.kind)
      const { state } = knowledgeVerification(repository, outcomes, revision.id, item.key)
      const read = viewUrl(caseId, 'work', { selected: revision.id }) + '#knowledge-detail'
      const lifecycle = knowledgeLifecycle(repository, caseId, revision.objectId)
      const table = lifecycle.state === 'active' ? decisionTables?.get(revision.id) : undefined
      const title = table?.title ?? item.title, summary = table?.summary ?? item.statement
      const application = item.discovery?.application
      const needsSupplement = lifecycle.state === 'active' && supplementState(revision.id, item, state, questions).needsSupplement
      return '<article class="dt-knowledge-card knowledge-wrap" data-knowledge-object="' + e(revision.objectId) + '" data-knowledge-lifecycle="' + lifecycle.state + '"' + (lifecycle.state !== 'active' ? ' hidden' : '') + (needsSupplement ? ' data-knowledge-needs-supplement' : '') + ' data-knowledge-state="' + state + '" data-knowledge-search="' + e([item.title, item.statement, table?.title, table?.summary, application?.question, kindLabel, ...Object.values(item.scope)].join(' ')) + '">' +
        '<a class="knowledge-card" data-tacit-drawer="知识与原文依据" href="' + e(read) + '"><div class="card-top"><span class="tag neutral">' + kindLabel + '</span><span class="tag ' + (state === 'verified' ? 'verified' : 'limited') + '">' + knowledgeStates[state] + '</span></div>' +
        '<h3>' + e(title) + '</h3><p class="dt-knowledge-excerpt">' + e(summary) + '</p><div class="card-meta"><span class="meta-left"><span>' + uiIcon('link') + new Set(item.citations.map(citation => citation.sourceId + ':' + citation.regionId)).size + ' 处依据</span><span>v' + revision.revision + '</span></span>' + uiIcon('arrow').replace('dt-icon icon', 'dt-icon icon card-arrow') + '</div></a>' +
        (lifecycle.state === 'active' ? '<button type="button" class="quick-use button secondary compact" data-tacit-use-knowledge="' + e(useKnowledgePrompt(item, revision.id)) + '">' + (application ? '按判断表使用' : '使用这条知识') + ' →</button><a class="quick-verify button secondary compact" data-tacit-drawer="快速验证" aria-label="快速验证：' + e(item.title) + '" href="' + e(viewUrl(caseId, 'work', { selected: revision.id, recheck: revision.id }) + '#knowledge-verify') + '">快速验证</a>' : '<span class="dt-knowledge-lifecycle-label">' + (lifecycle.state === 'archived' ? '已归档' : '已删除 · 可恢复') + '</span>') + '</article>'

  })
  return { count: latest.filter(item => knowledgeLifecycle(repository, caseId, item.objectId).state === 'active').length, html: cards.join('') || '<div class="dt-output-empty"><h3>知识正在积累</h3><p>已提交的业务知识会显示在这里，并标明依据和核验状态。</p></div>' }
}
/** The overview surfaces the latest usable content and assurance, with detail available on demand. */
export function delegationResultSummary(repository: DomainRepository, workspace: DomainWorkspace, caseId: string): string {
  const result = workspace.latestResult('local', caseId)
  if (!result) return readableResults(repository, workspace, caseId)
  const output = (repository.revision(result.id)?.value as { output?: Output } | undefined)?.output
  const outcomes = caseOutcomes(repository, caseId), assurance = outcomes.items.find(item => item.candidateRevisionId === result.id)
  const verification = assurance?.verification
  const verdict = assurance?.needsRevalidation ? '依据或范围有变化，需重新核验。'
    : verification?.revisionId ? (verification.independent ? '独立核验：' : '非独立记录：') +
      (verification.verdict === 'supported' ? '支持本版本。' : verification.verdict === 'contradicted' ? '存在反证，相关判断待修正。' : '部分判断证据不足，尚待修正。') +
      '已检查 ' + verification.checked + '/' + verification.targets + ' 项，' + verification.supported + ' 项获得支持。' : '候选成果，尚无通过的独立核验。'
  const pack = resultPack(result, workspace.events('local', caseId)), query = new URLSearchParams({ result: result.id, pack: pack.id, assurance: outcomes.digest })
  const points = output?.matters.slice(0, 1).map(item => '<li><b>' + e(item.title) + '</b><p>' + e(item.understanding.slice(0, 360)) + (item.understanding.length > 360 ? '…' : '') + '</p></li>').join('')
  return guitarResults(repository, caseId) + '<article class="wb-result-card"><h3>' + e(assurance?.title ?? result.workCase.title) + '</h3><p class="wb-assurance">' + e(verdict) + '</p>' +
    (points ? '<ul>' + points + '</ul>' : '<p>' + e(result.content.slice(0, 180)) + (result.content.length > 180 ? '…' : '') + '</p>') +
    '<p class="muted">适用条件、未解决项和原文依据见完整报告。候选成果及辅助判断不代表实际业务完成；正式发布仍需门禁及人工批准。</p>' +
    '<div class="wb-actions"><a class="button" data-tacit-drawer="成果与依据" href="' + e(viewUrl(caseId, 'results', { result: result.id })) + '">审阅完整成果与依据 →</a><a class="button secondary" download href="/tacit/result.md?' + e(query) + '">下载可读报告</a></div></article>'
}
export function readableResults(repository: DomainRepository, workspace: DomainWorkspace, caseId: string, selectedResult?: string): string {
  const outcomes = caseOutcomes(repository, caseId), results = workspace.results('local', caseId, selectedResult ? new Set([selectedResult]) : undefined), revisions = repository.revisions(caseId)
  const guitars = guitarResults(repository, caseId)
  const materials = new Map(revisions.filter(revision => revision.kind === 'material').map(revision => [revision.objectId, revision.value as Material]))
  if (!results.length && currentDelegation(repository, caseId)) return guitars || '<article id="output" class="wb-empty"><h2 class="wb-status-title"><span class="wb-status-spinner" aria-hidden="true"></span>成果准备中</h2><p>委托已保存。DeepTacit 会在授权范围内收集依据、调查并衔接核验；实际动作和等待原因见“当前工作”。成果保存后会在这里显示，不需要重复提交调查。</p><a class="button secondary" href="' + e(viewUrl(caseId, 'progress')) + '">查看当前工作与等待原因 →</a></article>'
  if (!results.length) return guitars || '<article id="output" class="wb-empty"><h2>还没有调查结果</h2><p>这不是页面加载失败。请先添加材料并提交调查；材料解析完成也不等于 AI 已经给出结论。</p><a class="button" href="' + e(viewUrl(caseId, 'materials')) + '">去添加材料</a><p><a class="button secondary" href="' + e(viewUrl(caseId, 'progress')) + '">已经提交过？查看进度和暂停原因</a></p></article>'
  const records = '<h2>调查结果与依据</h2><p>先看正文和适用条件，再核对原文。AI 核验、系统发布、人工确认是不同状态。</p>' + results.map((result, index) => {
    const candidate = revisions.find(revision => revision.id === result.id), output = (candidate?.value as { output?: Output } | undefined)?.output
    const assurance = outcomes.items.find(item => item.candidateRevisionId === result.id)
    const pack = resultPack(result, workspace.events('local', caseId))
    const query = new URLSearchParams({ result: result.id, pack: pack.id, assurance: outcomes.digest })
    const sourceLinks = (citations: { sourceId: string; regionId: string; quote: string }[]) => citations.length ? '<details class="wb-citations"><summary>核对原文依据 · ' + citations.length + '</summary>' + citations.map(citation =>
      '<blockquote><p>' + e(citation.quote) + '</p><small>' + e(materials.get(citation.sourceId)?.title ?? citation.sourceId) + ' · ' + e(citation.regionId) + '</small><p><a class="button secondary" href="' + e(viewUrl(caseId, 'materials', { source: citation.sourceId, region: citation.regionId })) + '">查看该位置与相邻原文 →</a></p></blockquote>').join('') + '</details>' : ''
    const current = !!assurance
    const verified = assurance?.verification.independent && assurance.verification.verdict === 'supported' && assurance.publication.publishable && !assurance.needsRevalidation
    const labels = '<div class="wb-assurance" aria-label="结果状态"><span>' + (result.origin === 'manual_entry' ? '人工登记' : result.origin === 'legacy_import' ? '历史导入' : 'AI 候选') + '</span><span>' +
      (assurance?.needsRevalidation ? '需要重新核验' : verified ? '独立 AI 核验支持' : '尚无通过的独立核验') + '</span><span>' +
      (assurance?.publication.current ? '系统记录已发布' : '尚未系统发布') + '</span><span>' + (assurance?.expert.confirmed ? '人工已确认该修订' : '人工尚未确认') + '</span></div>'
    const verification = assurance?.verification
    const verdicts: Record<string, string> = { supported: '核验支持', contradicted: '存在反证', insufficient: '证据不足' }
    const summary = '<section class="wb-verification-summary" aria-label="该结果版本的核验结论"><h3>当前核验结论</h3><p>' +
      (assurance?.needsRevalidation ? '材料或范围已变化，以下核验记录保留作历史依据，需重新核验。' : '') +
      (verification?.revisionId ? (verification.independent ? '独立 Session：' : '非独立记录，不能作为独立核验：') + e(verdicts[verification.verdict ?? ''] ?? '尚无可用结论') +
        '；已检查 ' + verification.checked + '/' + verification.targets + ' 项，其中 ' + verification.supported + ' 项获得支持。' : !current ? '此历史修订不在当前有效成果投影中，请通过原始修订与技术追溯核对历史记录。' : '尚无绑定该确切结果版本的核验记录。') + '</p>' +
      (verification?.reason ? '<p>' + e(verification.reason) + '</p>' : '') +
      (verification?.checks.length ? '<details><summary>查看逐项核验理由 · ' + verification.checks.length + '</summary><div class="coverage-gap-scroll">' + verification.checks.map(check =>
        '<section><h4>' + e(check.group + ' / ' + check.key) + ' · ' + e(verdicts[check.verdict] ?? check.verdict) + '</h4><p>' + e(check.reasoning) + '</p></section>').join('') + '</div></details>' : '') +
      '<p class="muted">下方正文是提交时的历史快照，其中“待核验”等措辞保持原样；后续状态以本版本的独立记录为准。核验不等于人工批准或实际业务完成。</p></section>'
    const reasoning = (item: Output['knowledge'][number]) => !item.discovery ? '' : '<details class="wb-knowledge-reasoning"><summary>查看规则如何得出与适用边界</summary><p>产生方式：' +
      e(({ material_explicit: '材料明示', cross_material_derivation: '跨材料推导', case_induction: '案例归纳' })[item.discovery.method]) + '。产生方式不代表支持程度；核验结果另见逐项记录。</p><p>' + e(item.discovery.rationale) + '</p>' +
      '<h4>前提</h4>' + item.discovery.premises.map(premise => '<p>' + e(premise.statement) + '</p>' + sourceLinks(premise.citations)).join('') +
      '<h4>其他解释</h4>' + item.discovery.alternatives.map(alternative => '<p>' + e(alternative.explanation) + '；区分依据：' + e(alternative.distinction) + '</p>' + sourceLinks(alternative.citations)).join('') +
      '<h4>反例与限制</h4>' + item.discovery.counterexamples.map(counter => '<p>' + e(counter.observation) + ' · ' + e(({ limits: '限制适用范围', refutes: '反驳规则', unresolved: '影响待核对' })[counter.effect]) + '</p>' + sourceLinks(counter.citations)).join('') +
      item.discovery.boundaries.map(boundary => '<p>' + e(boundary) + '</p>').join('') +
      '<h4>调查过程与未决问题</h4>' + item.discovery.search.map(search => '<p>' + e(search.query) + '：' + e(search.outcome) + '</p>' + sourceLinks(search.citations)).join('') +
      item.discovery.openQuestions.map(question => '<p>' + e(question) + '</p>').join('') +
      '<details><summary>绑定的原始材料版本</summary>' + (item.discovery.evidenceVersions ?? []).map(version => '<p class="meta">' + e(version.sourceId) + ' · ' + e(version.materialRevisionId) + '<br>SHA256：' + e(version.sourceHash) + '</p>').join('') + '</details></details>'
    const body = output ?
      (output.investigationResolution ? '<section class="wb-conclusion"><h3>目前能回答到什么程度？</h3><p>' + e(output.investigationResolution.reason) + '</p>' + (output.investigationResolution.verdict !== 'supported' ? '<p class="notice">仍有未解决的范围或证据问题；不能把下面的条件式判断当作无条件结论。</p>' : '') + '</section>' : '') +
      output.matters.map(item => '<section class="wb-result-text"><h3>' + e(item.title) + '</h3><p>' + e(item.understanding) + '</p>' + sourceLinks(item.citations) + '</section>').join('') +
      output.artifacts.map(item => '<section class="wb-result-text"><h3>' + e(item.title) + ' <span class="tag">草稿 · 未执行</span></h3><p class="report-text">' + e(item.content) + '</p>' + sourceLinks(item.citations) + '</section>').join('') +
      '<details><summary>展开业务知识与适用条件 · ' + output.knowledge.length + '</summary>' + output.knowledge.map(item => '<section><h3>' + e(item.title) + '</h3><p>' + e(item.statement) + '</p><p class="muted">不确定性：' + e(item.uncertainty) + '</p>' + sourceLinks(item.citations) + reasoning(item) + '</section>').join('') + '</details>' : '<p class="report-text">' + e(result.content) + '</p>'
    const card = '<article class="wb-result-card"><p class="eyebrow">' + (selectedResult ? '指定结果版本' : index === 0 ? '最近保存的结果' : '较早保存的结果') + (!current ? ' · 历史修订，不能替代当前版本' : '') + '</p><h2>' + e(assurance?.title ?? result.workCase.title) + '</h2>' + labels +
      '<p class="muted">系统发布不等于现行 SOP、生效审批或生产执行；核验支持也不等于已读完全部材料。</p>' + summary + body +
      '<section class="wb-result-limits"><h3>限制与尚待核实</h3><p>' + e(result.limitations) + '</p></section>' +
      '<div class="wb-actions"><a class="button" download href="/tacit/result.md?' + e(query) + '">下载可读报告（Markdown）</a><a class="button secondary" download href="/tacit/result.json?' + e(query) + '">下载结构化记录（JSON）</a></div>' +
      '<details><summary>原始修订与技术追溯</summary><p class="meta">' + e(result.id) + '<br>' + e(result.at) + '</p><p class="muted">结果中的原始草稿文字保持原样。后续核验与发布状态以上方独立记录为准。</p></details></article>'
    return index === 0 ? card : '<details class="wb-history"><summary>查看较早结果 · ' + e(result.at) + '</summary>' + card + '</details>'
  }).join('')
  return guitars + '<section id="output">' + (selectedResult ? records : '<details class="wb-history"><summary>历史详情 · ' + results.length + ' 条</summary>' + records + '</details>') + '</section>'
}
