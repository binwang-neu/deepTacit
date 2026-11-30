/** Server-rendered skill drafts; opening this section never invokes a model or installs a skill. */
import { qualificationSummary, skillTrialForms } from './qualification-view.ts'
import { randomUUID } from 'node:crypto'
import { escape as e } from '../page.ts'
import type { DomainRepository } from '../domain/repository.ts'
import { skillEvaluationReport } from './evaluation.ts'
import { caseSkills } from './service.ts'
import type { SkillSpec, SkillCandidate, SkillRequest } from './contracts.ts'
import { hasSimulatedGaps, renderTrialGaps, type TrialGapHandling } from './gap-handling.ts'

export function skillSection(repository: DomainRepository, caseId: string, token: string): string {
  const skills = caseSkills(repository, caseId), eligible = skills.knowledge.filter(item => !item.needsRevalidation)
  const hidden = (name: string, value: string | number) => `<input type="hidden" name="${name}" value="${e(value)}">`
  const requestForm = (revision?: (typeof skills.requests)[number]) => {
    if (repository.readOnly() || !eligible.length) return ''
    const value = revision?.value as SkillRequest | undefined
    return '<form method="post" action="/tacit/skills/request">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) +
      hidden('expectedRevision', revision?.revision ?? 0) + (value?.pilot ? hidden('pilot', value.pilot) : '') + (value ? hidden('name', value.name) :
        '<label>技能标识<input name="name" required pattern="deeptacit-[a-z0-9]+(-[a-z0-9]+)*" maxlength="64" placeholder="deeptacit-ic-participant-check"></label><p class="muted">使用 deeptacit- 开头的小写英文与连字符，作为技能包名称。</p>') +
      '<label>编制目标<textarea name="objective" required maxlength="4000" placeholder="在哪种业务场景，核查什么，给谁使用，输出什么">' + e(value?.objective ?? '') + '</textarea></label>' +
      (value?.pilot ? hidden('outputMode', 'pack') + '<p>这是已有试点的更新，保留其能力范围与业务验收门禁。其他工作目标请创建新技能。</p>' : '<label>输出方式<select name="outputMode"><option value="single"' + (value?.schema !== 'deeptacit.skill-request.v2' || value.outputMode === 'single' ? ' selected' : '') + '>single：仅路由 Skill</option><option value="pack"' + (value?.schema === 'deeptacit.skill-request.v2' && value.outputMode === 'pack' ? ' selected' : '') + '>pack：路由 + 独立 Skill 草案（保留晋级阻断项）</option></select></label>') +
      '<fieldset><legend>选择规则依据（候选知识仍需核验）</legend>' + eligible.map(item => '<label><input type="checkbox" name="knowledgeRevisionIds" value="' + e(item.revisionId) + '"' +
        (value?.knowledgeRevisionIds.includes(item.revisionId) ? ' checked' : '') + '>' + e(item.title) + '</label>').join('') + '</fieldset>' +
      '<label>提交人<input name="actor" required maxlength="200"></label><button>' + (value ? '更新' : '编制') + '技能草案（调用 AI）</button></form>'
  }
  const evaluations = skillEvaluationReport(repository, caseId)
  const registrySummary = skills.registry.filter(item => item.current).map(item => { const value = item.value as { releaseId: string; mode: string; packages: { name: string }[] }; return '<details><summary>Skill Registry · ' + e(value.packages.map(pkg => pkg.name).join('、')) + '</summary><p>已原子激活 ' + e(value.releaseId) + ' · ' + e(value.mode) + ' · Registry 修订 ' + item.revision + '</p><p class="meta">启动和刷新时都会核对本地文件清单与摘要；检测到本地修改会拒绝装载。</p></details>' }).join('')
  const changeSummary = skills.changeSets.filter(item => item.current).map(item => '<details><summary>标准 change_set · ' + item.value.items.length + ' 项变化</summary><p class="meta">要求动作：' + e(item.value.requiredActions.join(' · ') || '无') + '</p>' + item.value.items.map(change => '<p>' + e(change.targetType + ':' + change.targetId) + ' → ' + e(change.actions.join('、')) + '<br>' + e(change.reason) + '</p>').join('') + '</details>').join('')
  const capabilitySummary = skills.capabilityBundles.filter(item => item.current).map(item =>
    '<details><summary>Capability Bundle · ' + item.capabilityCount + ' 项能力 · 业务任务覆盖 ' + item.coverage.covered + '/' + item.coverage.total + '</summary>' +
    '<p class="meta">内容分流：verified ' + item.contentRouting.verified + ' · reference ' + item.contentRouting.reference + ' · needs_review ' + item.contentRouting.needs_review + ' · rejected ' + item.contentRouting.rejected + '</p>' +
    (item.coverage.complete ? '<p>业务任务覆盖审计未发现缺口。</p>' : '<p class="notice">覆盖缺口 ' + item.coverage.gapTaskIds.length + ' 项；独立 Skill 晋级和发布必须先处理。</p>') +
    '<p class="meta">稳定 capability_id 不因标题、名称或 single/pack 包装方式改变。Bundle 只作为编译真相，业务知识与原件仍是业务真相。</p></details>').join('')
  return '<article id="business-skills"><h2>业务技能</h2><p class="muted">从同一份结构化业务规程生成四层产物：SKILL.md、条件与分支模型、证据与版本记录、路径行为评测要求。等待、升级与完成标准都有明确出口。只有独立规则与规程核验、完整真实模型装载评测、结构门禁和带 Harness 身份签名的人工业务批准全部满足后，才开放 staging 校验与原子发布。</p>' +
    (!eligible.length ? '<p>尚无可用于编制技能的当前知识。请先提交业务调查，形成带原件依据的工作知识；材料缺失或知识需复核时，先补充依据。</p>' :
      repository.readOnly() ? '<p>只读恢复模式：可查看和下载已有草案。</p>' :
      '<details><summary>创建业务技能草案</summary>' + requestForm() + '</details>') +
    skills.requests.map(item => { const value = item.value as SkillRequest; return '<details><summary>编制请求：' + e(value.name) + ' · 请求修订 ' + item.revision + '</summary><p>' + e(value.objective) + '</p>' + requestForm(item) + '</details>' }).join('') + capabilitySummary + changeSummary + registrySummary +
    (skills.candidates.length ? '<div id="skill-draft-history" class="coverage-gap-scroll" role="region" aria-label="技能草案记录" tabindex="0">' + skills.candidates.slice().reverse().map(item => {
      const value = item.value as SkillCandidate
      const spec = (repository.revision(value.specRevisionId)?.value as { spec?: SkillSpec })?.spec
      const releaseGate = evaluations.suites.find(suite => suite.candidateRevisionId === item.id && suite.thresholdsPassed && suite.realModelEvidence && suite.status === 'model_evaluated')
      const registry = skills.registry.find(entry => entry.current && entry.objectId === item.objectId.replace('skill-candidate-', 'skill-registry-'))
      const publishForm = !repository.readOnly() && item.current && !item.needsRevalidation && item.procedure && value.schema === 'deeptacit.skill-candidate.v2' && value.outputDigest && releaseGate
        ? '<form method="post" action="/tacit/skills/publish">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('candidateRevisionId', item.id) + hidden('expectedOutputDigest', value.outputDigest) + hidden('expectedRegistryRevision', registry?.revision ?? 0) + hidden('businessApproval', 'true') + '<label>人工业务批准理由<textarea name="reason" required maxlength="3000" placeholder="确认适用范围、业务责任、风险与启用决定"></textarea></label><label>批准人<input name="actor" required maxlength="200"></label><button>staging 校验并原子发布到 Skill Registry</button></form>' : ''
      return '<details><summary>' + e(item.objectId.replace('skill-candidate-', '')) + ' · 草案修订 ' + item.revision + (item.needsRevalidation ? ' · 依据变更，需复核' : item.current ? ' · 当前草案' : ' · 历史草案') + '</summary>' +
        (item.qualification && spec ? qualificationSummary(item.qualification, spec) : '<p>草案状态：请核对下方独立核验、行为评测与人工批准记录。</p>') + value.blockers.map(blocker => '<p class="meta">' + e(blocker) + '</p>').join('') +
        '<p class="meta">编制 Session：' + e(item.actor) + '<br>包摘要：' + e(value.bundleDigest) + '</p>' +
        (item.procedure ? '<p>结构化规程：' + item.procedure.flows.map(flow => e(flow.id) + ' · ' + flow.nodes + ' 个节点 · ' + flow.branches + ' 条关系 · ' + flow.waits + ' 处等待 · ' + flow.escalations + ' 处升级 · ' + flow.paths + ' 条评测路径').join('<br>') + '</p>'
          + '<a class="button secondary" href="/tacit/api/skills/procedure?case=' + encodeURIComponent(caseId) + '&amp;candidate=' + encodeURIComponent(item.id) + '">查看规程、证据版本与路径要求（JSON）</a>'
          : '<p class="muted">历史草案：没有结构化规程，继续保留可读；新发布前需重新编制。</p>') +
        (value.schema === 'deeptacit.skill-candidate.v2' && value.outputDigest
          ? '<p class="meta">输出方式：' + value.outputMode + ' · 交付计划摘要：' + e(value.deliveryPlanDigest ?? '') + '</p><a class="button secondary" download href="/tacit/api/skills/output.tar.gz?case=' + encodeURIComponent(caseId) + '&amp;candidate=' + encodeURIComponent(item.id) + '">下载 ' + value.outputMode + ' 草案输出（仅供隔离试用）</a>'
          : '<a class="button secondary" download href="/tacit/api/skills/draft.tar.gz?case=' + encodeURIComponent(caseId) + '&amp;candidate=' + encodeURIComponent(item.id) + '">下载历史草案包（仅供隔离试用）</a>') + publishForm +
        (!repository.readOnly() && item.current && !item.needsRevalidation ? '<form method="post" action="/tacit/skills/check">' + hidden('token', token) + hidden('key', randomUUID()) +
          hidden('caseId', caseId) + hidden('candidateRevisionId', item.id) + hidden('expectedDigest', item.digest) +
          '<label>核验申请人<input name="actor" required maxlength="200"></label><button>独立核验全部规则' + (item.procedure ? '与规程' : '') + '（调用 AI）</button></form>' +
          '<details><summary>冻结行为评测用例</summary><p>至少 10 个不同场景，覆盖六类边界。关键场景执行三次，分别创建加载与未加载任务；会消耗案件预算。参考答案仅供独立评判者，不能填入场景输入。</p>' +
          '<form method="post" action="/tacit/skills/evaluation">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('candidateRevisionId', item.id) + hidden('expectedDigest', item.digest) +
          '<label>指定模型（JSON：provider、model）<input name="model" required placeholder="{&quot;provider&quot;:&quot;xai&quot;,&quot;model&quot;:&quot;模型名称&quot;}"></label>' +
          (item.procedure ? '<p>每个场景还需 capabilityKey 与 procedurePathId，并覆盖全部规程路径。路径要求不是标准答案；请另拟独立保留场景与私有评分依据。</p>' : '') +
          '<label>固定场景与私有评分标准（JSON 数组）<textarea name="cases" required maxlength="500000" placeholder="场景 id、category、critical、input、expectedDecision、requiresQuestion、referenceAnswer、criteria；字段说明见评测接口文档"></textarea></label>' +
          '<label>申请人<input name="actor" required maxlength="200"></label><button>冻结用例并发起成对试用（调用 AI）</button></form></details>' : '') +
        (item.current && !item.needsRevalidation ? skillTrialForms(repository, caseId, item, token, item.qualification, spec) : '') + '</details>'
    }).join('') + '</div>' : '<p class="muted">尚未生成技能草案。</p>') +
    (skills.trialRequests.length ? '<h3>独立试用</h3><p>已提交 ' + skills.trialRequests.length + ' 次试用，已记录 ' + skills.trials.length + ' 份输出。试用输出不等于评测通过；独立评分见冻结评测区。</p>' +
      skills.trials.map(item => { const value = item.value as { mode: string; output: string; limitations: string[]; gapHandling?: TrialGapHandling }; return '<details><summary>' + (value.mode === 'loaded' ? '已装载技能' : '未装载对照') + (hasSimulatedGaps(value.gapHandling) ? ' · 模拟补位验证，待真实依据' : value.gapHandling ? ' · 业务信息缺口已标记' : '') + (evaluations.suites.some(suite => suite.pairs.some(pair => (pair.loadedTrialRevisionId === item.id || pair.baselineTrialRevisionId === item.id) && pair.judgmentRevisionId)) ? ' · 已独立评分（见评测报告）' : ' · 未评分') + (item.needsRevalidation ? ' · 依据变化，需重测' : '') + '</summary>' + (value.gapHandling ? '<pre>' + e(renderTrialGaps(value.gapHandling)) + '</pre>' : '') + '<pre>' + e(value.output) + '</pre>' +
        '<p>' + e(value.limitations.join('；')) + '</p><p class="meta">消费者 Session：' + e(item.actor) + '</p></details>' }).join('') +
      '<a class="button secondary" href="/tacit/api/skills/trials?case=' + encodeURIComponent(caseId) + '" download="deeptacit-skill-trials.json">下载试用轨迹与实际调用状态</a>' : '') +
    (skills.checkRequests.length ? '<h3>独立规则核验</h3><p>已申请 ' + skills.checkRequests.length + ' 次，已记录 ' + skills.checks.length + ' 份核验。</p>' + skills.checks.map(item => {
      const value = item.value as { status: string; checks: { ruleId: string; verdict: string; rationale: string; gaps: string[] }[]; procedureChecks?: { targetId: string; verdict: string; rationale: string; gaps: string[] }[];
        gapChecks?: { questionId: string; verdict: string; rationale: string }[] }
      return '<details><summary>' + (value.status === 'supported' ? '规则依据核验通过' : '规则存在缺口或反证') + (item.needsRevalidation ? ' · 依据变更需复核' : '') + '</summary>' +
        value.checks.map(check => '<p><b>' + e(check.ruleId) + '</b> · ' + e(check.verdict) + '<br>' + e(check.rationale) + '<br>' + e(check.gaps.join('；')) + '</p>').join('') +
        (value.gapChecks?.map(check => '<p><b>缺口范围 / ' + e(check.questionId) + '</b> · ' + e(check.verdict) + '<br>' + e(check.rationale) + '</p>').join('') ?? '') +
        (value.procedureChecks?.map(check => '<p><b>' + e(check.targetId) + '</b> · ' + e(check.verdict) + '<br>' + e(check.rationale) + '<br>' + e(check.gaps.join('；')) + '</p>').join('') ?? '') + '<p>核验不代表专家确认或正式发布。</p></details>'
    }).join('') : '') +
    (evaluations.suites.length ? '<h3>冻结行为评测</h3>' + evaluations.suites.map(suite => '<details><summary>' + suite.scenarios + ' 个场景 · ' + suite.pairs.filter(pair => pair.scores).length + '/' + suite.pairs.length + ' 组已评分 · ' + e(suite.status) + '</summary>' +
      '<p>' + e(suite.blockers.join('；')) + '</p><p>关键场景全部通过：' + (suite.criticalPassed ? '是' : '否') + '；已证明对照改善：' + (suite.improves ? '是' : '否') + '；完整真实模型记录：' + (suite.realModelEvidence ? '是' : '否') + '</p>' +
      (suite.pathCoverage ? '<p>规程路径：' + suite.pathCoverage.paths.map(path => e(path.flowId + '/' + path.pathId) + ' · ' + path.assessed + ' 组已评判 · ' + (path.passed ? '通过' : '未通过或未完成')).join('<br>') + '</p>' : '') +
      suite.pairs.filter(pair => pair.loadedTrialRevisionId && pair.baselineTrialRevisionId && !pair.judgmentRequestRevisionId).map(pair => repository.readOnly() ? '' :
        '<form method="post" action="/tacit/skills/judgment">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('suiteRevisionId', suite.suiteRevisionId) +
        hidden('loadedTrialRevisionId', pair.loadedTrialRevisionId!) + hidden('baselineTrialRevisionId', pair.baselineTrialRevisionId!) +
        '<p>' + e(pair.scenarioId) + ' · 第 ' + pair.repetition + ' 次</p><label>申请人<input name="actor" required maxlength="200"></label><button>独立评判这组输出（调用 AI）</button></form>').join('') + '</details>').join('') +
      '<a class="button secondary" href="/tacit/api/skills/evaluations?case=' + encodeURIComponent(caseId) + '" download="deeptacit-skill-evaluations.json">下载评测报告与缺失项</a>' : '') +
    '<a class="button secondary" href="/tacit/api/skills?case=' + encodeURIComponent(caseId) + '" download="deeptacit-skills.json">下载技能状态与修订记录（JSON）</a></article>'
}
