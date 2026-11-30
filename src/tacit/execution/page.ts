/** Server-rendered investigation, source coverage, differences and review workspace. */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { digest } from '../model.ts'
import { localConfig, modelEndpoint, apiProtocol } from '../deepseek.ts'
import type { TacitStore } from '../store.ts'
import type { Investigations } from './service.ts'
import { currentKnowledge, reviewTarget } from './knowledge.ts'
import { executionPack } from './export.ts'
import { evidenceWorkspace } from './evidence-page.ts'
import { sourceOrigins, locationContext } from './evidence-workspace.ts'
import { stages, type Run, type Citation } from './types.ts'
const e = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const labels: Record<string, string> = {
  inventory: '材料盘点', parse: '结构解析与识读', investigate: '关联材料调查', analyze: '分段分析', reinvestigate: '分析后补证', synthesize: '交叉综合', validate: '证据校验', publish: '成果发布',
  queued: '排队', running: '运行中', waiting: '等待续跑', partial: '部分完成', completed: '完成', failed: '失败', cancelled: '已停止',
  complete: '结构读取完成', unreadable: '不可读', permission_required: '需要权限', unsupported: '暂不支持',
  confirm: '确认', reject: '驳回', needs_evidence: '补充依据', adjust_scope: '调整适用范围',
  candidate: '待核定', confirmed_local: '本地审阅已确认', rejected: '已驳回', needs_revalidation: '来源已更新，需重新核验',
  conflicted: '存在冲突', superseded: '已由核定版本替代', scope_adjusted: '适用范围已调整', needs_recheck: '依赖已变化，需复核',
  needs_review: '待审阅', answered_local: '回答已由本地审阅确认', open: '未解决', draft: '草案', pending: '待执行', gap: '存在缺口',
  not_run_with_real_model: '尚未完成真实模型运行', awaiting_business_baseline: '等待业务核定评测基准', awaiting_semantic_review: '等待逐项语义核读',
  semantic_review_failed: '存在未通过项', business_review_passed: '本地业务核读通过', no_applicable_assertions: '没有适用断言', required: '待核读', pass: '通过', fail: '不通过', not_applicable: '不适用'
}
export function investigationPage(service: Investigations, store: TacitStore, token: string, params: URLSearchParams, message = '', draft?: URLSearchParams): string {
  let run = params.get('run') ? service.repository.get(service.project, params.get('run')!) : undefined
  if (params.has('run') && !run) throw new Error('本项目未找到调查任务。')
  const cases = store.cases(service.project)
  const caseId = run?.caseId ?? params.get('case') ?? cases[0]?.id ?? '', current = store.workCase(service.project, caseId)
  if (params.has('case') && (!current || current.id !== params.get('case'))) throw new Error('本项目未找到该工作事项。')
  const runs = service.repository.summaries(service.project, current?.id)
  if (!run && current && runs[0]) run = service.repository.get(service.project, runs[0].id)
  const active = Boolean(run && ['queued', 'running'].includes(run.status))
  const reviews = run ? service.repository.lineageReviews(service.project, run.id) : []
  const pack = run ? executionPack(run, reviews, service.repository.evaluations(service.project, run.id)) : undefined
  let modelNotice = '模型服务尚未配置；可先运行采集与解析。'
  let modelReady = false
  try {
    const config = (service.options.configuration ?? localConfig)()
    modelReady = true
    modelNotice = '模型配置：' + (config.provider ?? 'deepseek') + ' / ' + config.model + '；协议：' + apiProtocol(config) + '；请求地址：' + modelEndpoint(config)
  } catch { /* Only safe configuration metadata reaches the page. */ }
  const hidden = (k: string, v: unknown) => '<input type="hidden" name="' + e(k) + '" value="' + e(v) + '">'
  const time = (value: string) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
  const collected = Boolean(run?.mode === 'collect' && run.stages.investigate?.done && !run.output && !active && run.status === 'partial')
  const status = collected ? '材料已就绪，待生成分析' : run ? labels[run.status] : '尚未开始调查'
  const sourceLink = (source: string, region = '') => {
    const query = new URLSearchParams(params); query.set('run', run!.id); query.delete('case'); query.set('source', source); query.set('region', region)
    return '/investigation?' + e(query.toString()) + '#source'
  }
  const common = () => hidden('token', token) + hidden('runId', run?.id)
  const cite = (items: Citation[]) => '<details><summary>查看原文依据 · ' + items.length + '</summary>' + items.map(c =>
    '<blockquote><a href="/investigation?run=' + e(run!.id) + '&amp;source=' + e(c.sourceId) + '&amp;region=' + encodeURIComponent(c.regionId) + '#source">'
    + e(run!.sources.find(s => s.id === c.sourceId)?.title) + ' / ' + e(c.regionId) + '</a><p>' + e(c.quote) + '</p></blockquote>').join('') + '</details>'
  const review = (targetId: string, target: unknown, cites: Citation[]) => {
    const evidenceIds = (run?.evidence ?? []).filter(ev => cites.some(c => digest(c) === digest({ sourceId: ev.sourceId, regionId: ev.regionId, quote: ev.quote }))).map(ev => ev.id)
    const history = reviews.filter(r => r.targetId === targetId)
    return '<details><summary>核对这条内容，记录是否认可 · ' + history.length + '</summary>' + history.map(r => '<p>' + e(labels[r.decision]) + ' · ' + e(r.actor) + ' · ' + e(r.at) + '<br>' + e(r.reason) + '</p>').join('')
      + '<form method="post" action="/investigation/review">' + common() + hidden('targetId', targetId) + hidden('expectedDigest', digest(reviewTarget(run!, targetId) ?? target)) + hidden('evidenceIds', JSON.stringify(evidenceIds))
      + '<label>审阅决定<select name="decision"><option value="needs_evidence">补充依据</option value="confirm">确认该版本内容</option><option value="reject">驳回</option><option value="adjust_scope">调整适用范围</option></select></label>'
      + '<label>本地审阅人<input name="actor" required maxlength="100"></label><label>依据与原因<textarea name="reason" required maxlength="3000"></textarea></label>'
      + '<details><summary>高级：调整适用范围时填写</summary><p>仅选择“调整适用范围”时需要填写，可请管理员协助。</p><label>完整范围 JSON<textarea name="scope" placeholder="process、product、stage、batch、sopVersion、node"></textarea></label></details><button>保存审阅记录</button></form></details>'
  }
  let body = '<nav aria-label="主导航"><a class="button secondary" href="/' + (current ? '?case=' + e(current.id) : '') + '">我的业务</a><a class="button secondary" href="/investigation' + (current ? '?case=' + e(current.id) : '') + '" aria-current="page">分析文件和附件</a><span class="muted">' + e(service.project) + '</span></nav>'
    + '<h1>分析文件和附件</h1><p class="muted">把同一业务的聊天文件、截图和文档放在一起，整理业务规则，并保留每条结论的原文依据。</p>'
    + '<details class="technical"><summary>' + (modelReady ? '模型已配置 · 查看连接信息' : '模型未配置 · 可先整理材料') + '</summary><p class="meta">' + e(modelNotice) + '</p><p>配置成功不代表模型服务已通过真实调用验证。</p></details>'
    + '<p class="meta">生成的知识需要业务核定；采集与本地检索不调用模型。</p>'
    + (message ? '<p role="alert" class="notice error">' + e(message) + '</p>' : '')
    + '<div class="layout"><aside><section><h2>选择要分析的业务</h2>' + cases.map(c => '<p><a' + (c.id === current?.id ? ' aria-current="page" class="selected"' : '') + ' href="/investigation?case=' + e(c.id) + '">' + e(c.title) + '</a></p>').join('')
    + '<a class="button secondary" href="/">＋ 添加要分析的业务</a></section>'
    + '<section><details' + (run && run.id !== runs[0]?.id ? ' open' : '') + '><summary>查看以前的分析记录</summary><p class="meta">每次整理都会单独保存，可查看当时的材料和结果。时间为北京时间。</p>' + runs.map(r => '<p><a' + (r.id === run?.id ? ' aria-current="true"' : '') + ' href="/investigation?run=' + e(r.id) + '">' + e(time(r.at)) + (r.id === runs[0]?.id ? ' · 最新' : '') + '</a><br><small>'
      + (r.mode === 'collect' && r.stages.investigate?.done && r.status === 'partial' ? '材料已就绪' : e(labels[r.status])) + '</small></p>').join('') + (!runs.length ? '<p class="muted">尚无调查记录。</p>' : '') + '</details></section></aside><article>'
  if (!current) body += '<section class="hero"><h2>先告诉我们要了解哪个业务</h2><p>写清业务目标和范围，再导入聊天文件、截图等材料。已有事项会显示在左侧。</p><a class="button" href="/">填写业务名称和目标</a></section>'
  if (current) body += '<nav class="workflow" aria-label="使用步骤"><a href="/?case=' + e(current.id) + '#case-setup">1 · 选业务</a><a href="' + (run ? '#materials' : '#new-investigation') + '"' + (!run || active && !run.stages.investigate?.done ? ' aria-current="step"' : '') + '>2 · 整理材料</a>'
    + (run ? '<a href="#progress"' + (!run.output && !(active && !run.stages.investigate?.done) ? ' aria-current="step"' : '') + '>3 · 生成分析</a>' : '<span>3 · 生成分析</span>')
    + (run?.output ? '<a href="#knowledge" aria-current="step">4 · 核对并下载</a>' : '<span>4 · 核对并下载</span>') + '</nav>'
    + '<details class="usage-help"><summary>第一次使用？查看操作说明和菜单含义</summary><ol><li><strong>选业务：</strong>确定要了解的流程和问题，同一业务的材料保存在一起。</li><li><strong>整理材料：</strong>填写本机资料文件夹路径，点击“读取并整理材料”，完成后检查原文和未读到的附件。这一步不生成业务结论。</li><li><strong>生成分析：</strong>材料确认后，点击“生成分析 / 查进度”，再提交分析。会调用已配置的 AI 服务。</li><li><strong>核对并下载：</strong>分析完成后，先看“业务经过”，再看“业务规则”“报告草稿”和“待确认问题”，展开原文依据核对，最后下载结果。</li></ol><p><strong>菜单含义：</strong>“业务规则”是从记录中提炼的处理经验；“报告草稿”是可以继续修改的交付内容；“待确认问题”是需要向业务人员追问的内容；“补缺失材料”列出没读到或没读全的文件与链接。</p><p>当前版本读取本机文件夹，尚不支持在页面上传文件。只有粘贴文字时，请回“我的业务”选择“粘贴文字并分析”。</p></details>'
    + '<section id="overview"><h2>' + e(current.title) + '</h2><p>' + e(current.objective) + '</p><details><summary>查看业务范围</summary><p>' + e(current.scope) + '</p></details>'
    + (run ? '<div class="hero"><span class="badge">' + e(status) + '</span><p>' + (active ? '正在' + e(labels[run.stage]) + '，可以先查看已有材料。' : collected ? '文件已读取，还没有生成业务结论。先查看材料是否齐全，再点击“生成分析 / 查进度”提交分析。' : run.output ? '分析已生成。请检查业务规则是否符合实际，展开原文依据核对；报告草稿与待确认问题可供后续工作使用。' : '上次调查尚未完成，已保存检查点。请查看运行说明后继续。')
      + '</p><div class="actions"><a class="button" href="' + (run.output ? '#knowledge' : collected || active ? '#materials' : '#progress') + '">' + (run.output ? '核对业务规则' : collected || active ? '查看材料原文' : '查看原因并继续') + '</a>'
      + (collected ? '<a class="button" href="#progress">生成分析 / 查进度</a>' : '') + '<a class="button secondary" href="#gaps">查看缺失材料</a></div></div>'
      + (run.id !== runs[0]?.id ? '<p class="notice">正在查看历史调查。<a class="button secondary" href="/investigation?case=' + e(current.id) + '">返回最新调查</a></p>' : '')
      + (run.caseRevision !== current.revision ? '<p class="notice">此调查基于旧事项版本；修改后的目标与范围请建立新一轮调查。</p>' : '') : '<p>第一步：把聊天文件、截图和附件放进同一个本机文件夹，在下方填写文件夹路径，然后点击“读取并整理材料”。</p>')
    + '<details id="new-investigation"' + (!run || draft ? ' open' : '') + '><summary>' + (run?.stages.parse?.done ? '补充文件后，重新整理材料' : '添加聊天文件、截图和附件') + '</summary>'
    + (active ? '<p>本轮正在执行，请先查看进度；结束后可建立新一轮调查。</p>' : '')
    + (active ? '' : '<form method="post" action="/investigation/start">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current.id)
    + hidden('expectedRevision', current.revision) + hidden('parentRunId', run?.stages.parse?.done ? run.id : '')
    + '<p>将文件放到下方允许范围内的文件夹，再填写完整路径。系统会从聊天文件中提取图片和关联链接，不用逐张粘贴。</p><label>材料所在的本机文件夹<input name="directory" required value="' + e(draft?.get('directory') ?? run?.directory ?? join(service.options.inputRoot, '聊天记录')) + '"></label><p class="meta">可读取的文件夹范围：' + e(service.options.inputRoot) + '</p>'
    + '<label>本次要做什么<select name="mode"><option value="collect">只读取并整理材料（推荐第一步，不调用 AI）</option><option value="model"' + (!modelReady ? ' disabled' : draft?.get('mode') === 'model' ? ' selected' : '') + '>读取材料并生成分析（调用 AI）</option></select></label><p class="meta">采集会读取本地原件，并在现有授权及预算内尝试关联链接。模型分析会将材料发送至已配置的模型服务。</p>'
    + '<details' + (draft?.get('runtime') === 'harness' || draft?.get('refreshLinks') && draft.get('refreshLinks') !== 'reuse' ? ' open' : '') + '><summary>高级选项：关联材料与执行方式</summary><label>执行运行时<select name="runtime"><option value="bounded">标准业务工作流（推荐）</option><option value="harness"' + (draft?.get('runtime') === 'harness' ? ' selected' : '') + '>DeepTacit 调查 Agent</option></select></label>'
    + '<label>关联材料读取策略<select name="refreshLinks"><option value="reuse">沿用既有快照，仅获取新发现链接</option><option value="incomplete"' + (draft?.get('refreshLinks') === 'incomplete' ? ' selected' : '') + '>重读有缺口的关联链接</option><option value="all"' + (draft?.get('refreshLinks') === 'all' ? ' selected' : '') + '>重新检查所有关联链接</option></select></label>'
    + '<p class="muted">采集结果也能作为增量基线。沿用记录会保留原读取时间；重新读取受本轮预算和现有授权约束。</p>'
    + '</details><p class="meta">模型调查上限默认120次调用、120万token、30分钟，费用估算上限30元；以模型服务实际计费为准。</p><button data-busy-label="正在开始整理…">读取并整理材料</button><p class="meta">默认只读取并整理材料。选“读取材料并生成分析”时，此按钮也会启动 AI 分析。</p></form>') + '</details></section>'
    + (run ? '<nav class="section-nav" aria-label="调查页导航"><a class="button secondary" href="#overview">当前进展</a><a class="button secondary" href="#materials">看材料原文</a>' + (run.output ? '<a class="button secondary" href="#matters">看业务经过</a><a class="button secondary" href="#knowledge">看业务规则</a><a class="button secondary" href="#artifacts">看报告草稿</a><a class="button secondary" href="#questions">看待确认问题</a>' : '') + '<a class="button secondary" href="#gaps">补缺失材料</a><a class="button secondary" href="#progress">生成分析 / 查进度</a><a class="button secondary" href="#exports">下载结果</a></nav>' : '')
  if (run && pack) {
    const usage = run.calls.reduce((n, c) => n + (c.inputTokens ?? 0) + (c.outputTokens ?? 0), 0)
    const cost = run.calls.reduce((n, c) => n + (c.estimatedCost ?? 0), 0)
    body += evidenceWorkspace(run, params)
    body += '<section id="progress"><h2>生成分析 / 查进度 · ' + e(status) + '</h2><details' + (active ? ' open' : '') + '><summary>查看各阶段进度与用量</summary><ol class="stages">' + stages.map(s =>
      '<li class="' + (run.stages[s]?.done ? 'done' : run.stage === s ? 'current' : '') + '">' + e(labels[s]) + ' · ' + (run.stages[s]?.done ? '已完成' : run.stage === s ? '当前阶段' : '待执行') + '</li>').join('')
      + '</ol><p class="meta">' + e(run.id) + '<br>' + e(run.runtime) + ' · ' + run.sources.length + ' 份来源 · ' + run.reads.length + ' 次读取 · '
      + run.calls.length + ' 次模型调用 · ' + usage + ' token（未知调用按预留量计） · 估算 ' + cost.toFixed(4) + ' 元 · ' + (run.elapsedMs / 1000).toFixed(1) + ' 秒</p></details>'
      + (run.error && !collected ? '<p role="status" class="notice">' + e(run.error) + '</p>' : '')
      + (active ? '<p data-investigation-run="' + e(run.id) + '">任务后台执行，可刷新查看。</p><form method="post" action="/investigation/cancel">' + common() + '<button>停止调查</button></form>'
        : !run.stages.publish?.done ? '<form method="post" action="/investigation/resume">' + common()
          + '<h3>' + (collected ? '下一步：生成业务分析' : '继续未完成的调查') + '</h3><label>继续方式<select name="mode"><option value="model"' + (!modelReady ? ' disabled' : '') + '>生成业务分析（调用 AI）</option><option value="collect"' + (!modelReady ? ' selected' : '') + '>只继续读取材料（不生成分析）</option></select></label>'
          + '<p class="meta">生成分析会发送本轮材料至已配置的模型服务，受累计预算约束。有新文件或材料内容更新时，请使用上方“补充文件后，重新整理材料”。</p>'
          + (run.calls.some(c => ['started', 'unknown'].includes(c.status)) ? '<label><input type="checkbox" name="retryUnknown" value="yes">允许重试结果未知的模型调用（可能重复计费）</label>' : '')
          + '<details><summary>调整累计预算</summary><label>最大调用次数<input type="number" name="maxCalls" value="' + run.budget.maxCalls + '" min="1" max="200"></label>'
          + '<label>最大累计token<input type="number" name="maxTokens" value="' + run.budget.maxTokens + '" min="1000" max="3000000"></label>'
          + '<label>最大累计耗时（毫秒）<input type="number" name="maxElapsedMs" value="' + run.budget.maxElapsedMs + '" min="1000" max="7200000"></label></details><button data-busy-label="正在继续调查…">确认并继续</button><p class="meta">选择生成业务分析后，点击此按钮会调用 AI；仅跳转到这里不会开始分析。</p></form>' : '')
      + '<div id="exports"><h3>下载这次的材料与结果</h3><p class="meta">' + (run.output ? '包含候选成果、证据和覆盖说明，审阅状态随版本保留。' : '当前仅有材料与读取记录，导出不包含尚未生成的业务分析。') + '</p><p><a class="button secondary" href="/investigation/export.md?run=' + e(run.id) + '&amp;pack=' + pack.id + '">下载可阅读报告（Markdown）</a> · <a class="button secondary" href="/investigation/export.json?run=' + e(run.id) + '&amp;pack=' + pack.id + '">下载结构化数据（JSON，供系统使用）</a></p>'
      + '<form method="post" action="/investigation/export.zip">' + common() + hidden('pack', pack.id)
      + '<label><input type="checkbox" name="includeOriginals" value="yes">同时包含二进制原件（可能含敏感信息，仅在本地打包）</label><button>下载材料与依据打包文件（ZIP）</button></form></div></section>'
    if (run.output) {
      const output = run.output, view = currentKnowledge(run, reviews)
      const evaluation = service.evaluation(run)
      body += '<section><details><summary>高级：按验收标准逐项检查</summary><h2>业务语义评测</h2><p>基准：' + e(labels[evaluation.businessBaseline] ?? evaluation.businessBaseline) + ' · 结论：' + e(labels[evaluation.verdict]) + '</p>'
        + '<p>关键词覆盖仅供检索；逐项核读依据后填写评测。默认基准仍待业务核定。</p>'
        + evaluation.assertions.map(a => '<details><summary>' + e(a.description) + ' · ' + e(labels[a.semanticReview]) + '</summary><p>应核读：' + e(a.expectedEvidence) + '</p><p>不可接受：' + e(a.unacceptable) + '</p>'
          + '<form method="post" action="/investigation/evaluate">' + common() + hidden('outputDigest', evaluation.outputDigest) + hidden('baselineDigest', evaluation.baselineDigest) + hidden('assertionId', a.id)
          + '<label>判断<select name="verdict"><option value="fail">不通过</option><option value="pass">通过</option><option value="not_applicable">不适用</option></select></label>'
          + '<label>本地评测人<input name="actor" required maxlength="100"></label><label>核读理由<textarea name="reason" required maxlength="3000"></textarea></label>'
          + '<label>依据的证据ID（JSON数组，通过时至少一项）<textarea name="evidenceIds" required>[]</textarea></label><button>保存本版本评测</button></form></details>').join('')
        + '<a class="button secondary" href="/investigation/evaluation.json?run=' + e(run.id) + '">下载评测记录</a></details></section>'
      body += '<section id="matters"><h2>业务经过（事项理解） · ' + output.matters.length + '</h2>' + output.matters.map(m => '<h3>' + e(m.title) + '</h3><p>' + e(m.understanding) + '</p><small>' + e(m.state) + '</small>' + cite(m.citations)).join('') + '</section>'
        + '<section id="knowledge"><h2>业务规则与处理经验（工作知识） · ' + output.knowledge.length + '</h2><p class="muted">这是从材料中提炼的候选规则。请展开原文依据，确认适用条件，再记录是否认可。</p>' + (run.knowledge ?? []).map(k => '<div class="finding"><h3>' + e(k.title) + ' <small>' + e(labels[view.knowledge.find(v => v.key === k.key)?.status ?? 'candidate']) + ' · 版本 ' + k.revision + '</small></h3><p>' + e(k.statement) + '</p>'
          + '<p class="meta">' + e(k.kind) + ' · ' + e(JSON.stringify(k.scope)) + '</p><p>不确定性：' + e(k.uncertainty) + '</p>'
          + (k.previousId ? '<p class="meta">前版：' + e(k.previousId) + ' · 关系：' + e(k.relation) + '</p>' : '')
          + cite([...k.citations, ...k.counterEvidence]) + review(k.id, k, [...k.citations, ...k.counterEvidence]) + '</div>').join('') + '</section>'
        + '<section id="artifacts"><h2>可用的报告与清单草稿（具体成果） · ' + output.artifacts.length + '</h2>' + output.artifacts.map(a => '<details><summary>' + e(a.title) + ' · 草案 / 未执行</summary><pre>' + e(a.content) + '</pre>'
          + cite(a.citations) + review('artifact:' + a.key, a, a.citations) + '</details>').join('') + '</section>'
        + '<section id="questions"><h2>需要向业务人员确认的问题（必要追问） · ' + output.questions.length + '</h2>' + output.questions.map(q => '<h3>' + e(q.question) + '</h3><p>' + e(q.reason) + '</p>' + cite(q.citations)
          + (q.answer ? '<p>候选回答：' + e(q.answer.text) + '</p>' + cite(q.answer.citations) + review('question:' + q.key, q, [...q.citations, ...q.answer.citations]) : '')).join('') + '</section>'
        + '<section><h2>证据记录 · ' + (run.evidence?.length ?? 0) + '</h2>' + (run.evidence ?? []).map(ev => '<details><summary>' + e(ev.locator) + ' · 待核读</summary><p>' + e(ev.quote) + '</p><p class="meta">'
          + '证据ID：' + e(ev.id) + '<br>' + e(ev.sourceId) + '<br>SHA256 ' + e(ev.sourceHash) + '</p></details>').join('') + '</section>'
        + '<section><h2>当前知识与依赖</h2><p>知识 ' + view.knowledge.length + ' 项；受影响成果 ' + (run.diff?.affectedArtifacts.length ?? 0) + ' 项；受影响追问 ' + (run.diff?.affectedQuestions.length ?? 0) + ' 项。</p>'
        + '<h3>成果状态</h3>' + view.artifacts.map(a => '<p>' + e(output.artifacts.find(v => v.key === a.key)?.title) + ' · ' + e(labels[a.status]) + '</p>').join('')
        + '<h3>追问状态</h3>' + view.questions.map(q => '<p>' + e(output.questions.find(v => v.key === q.key)?.question) + ' · ' + e(labels[q.status]) + '</p>').join('')
        + '<details><summary>查看版本与依赖记录</summary><pre>' + e(JSON.stringify(view, null, 2)) + '</pre></details></section>'
        + '<section><details><summary>高级：查看与上次分析的差异</summary><h2>修订与影响范围</h2><pre>' + e(JSON.stringify(run.diff, null, 2)) + '</pre>'
        + (run.parentRunId ? '<a class="button secondary" href="/investigation?run=' + e(run.parentRunId) + '">查看固定基线与旧版本</a>' : '<p>首轮调查，尚无增量基线。</p>') + '</details></section>'
    }
    body += (run.investigationTasks?.length ? '<section><details><summary>补证任务 · ' + run.investigationTasks.length + '</summary>' + run.investigationTasks.map(t => '<p>' + e(t.query) + ' · 第' + t.round + '轮 · ' + e(labels[t.status]) + '<br>' + e(t.reason ?? t.purpose) + '</p>').join('') + '</details></section>' : '')
      + (run.calls.length ? '<section><details><summary>模型提交检查与诊断 · ' + run.calls.length + ' 次调用</summary>' + run.calls.map(c => '<p>' + e(c.id) + ' · 遮蔽 ' + (c.policy?.events.length ?? 0) + ' 处<br>' + e(c.diagnostic ? JSON.stringify(c.diagnostic) : c.status) + '</p>').join('') + '</details></section>' : '')
    const selected = run.sources.find(s => s.id === params.get('source'))
    if (selected) {
      const requested = params.get('region') ?? '', region = selected.regions.find(r => r.id === requested || r.locator === requested)
      const neighbors = locationContext(selected, requested)
      const embedded = selected.images.filter(i => i.locator === requested).flatMap(i => run.sources.filter(s => s.hash === i.hash))
      const image = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(selected.kind)
      const back = new URLSearchParams(params); back.set('run', run.id); back.delete('source'); back.delete('region'); back.delete('case')
      body += '<section id="source"><a class="button secondary" href="/investigation?' + e(back.toString()) + '#materials">← 返回材料检索（保留筛选）</a><h2>定位原文 · ' + e(selected.title) + '</h2><p>' + e(selected.coverage === 'partial' ? '局部读取' : labels[selected.coverage]) + ' · ' + selected.regions.length + ' 个文字区域</p>'
        + (selected.warnings.length ? '<p class="muted">' + e(selected.warnings.join('；')) + '</p>' : '')
        + '<details><summary>查看文件指纹</summary><p class="meta">SHA256 ' + e(selected.hash) + '</p></details>'
        + sourceOrigins(run, selected.id).map(origin => '<p class="meta">' + (origin.depth === 1 ? '来自：' : '上游：') + '<a href="' + sourceLink(origin.sourceId, origin.region?.id ?? origin.locator) + '">' + e(origin.title) + ' · ' + e(origin.locator) + '</a>'
          + (origin.historical ? ' · 历史快照' : '') + (origin.region ? '<br>' + e(origin.region.speaker ?? '说话人未知') + ' · ' + e(origin.region.businessTime ?? '业务时间未知') + '<br>' + e(origin.region.text) : '') + '</p>').join('')
        + (image ? '<div class="image"><img src="/investigation/image?run=' + e(run.id) + '&amp;source=' + e(selected.id) + '" alt="固定原图">'
          + (region?.bbox && region.bbox.every(n => n >= 0 && n <= 1) ? '<div class="box" style="left:' + region.bbox[0]! * 100 + '%;top:' + region.bbox[1]! * 100 + '%;width:' + region.bbox[2]! * 100 + '%;height:' + region.bbox[3]! * 100 + '%"></div>' : '') + '</div>' : '')
        + (region ? '<blockquote><strong>' + e(region.locator) + '</strong><p>' + e(region.text) + '</p><small>' + e(region.businessTime ?? '业务时间未知') + ' · ' + e(region.speaker) + '</small></blockquote>' : '')
        + (!region && (neighbors.length || embedded.length) ? '<h3>图片或结构位置 · ' + e(requested) + '</h3><p class="muted">该位置没有独立正文；以下为所在位置附近的记录，不能视为截图本身的文字。</p>'
          + neighbors.map(r => '<blockquote><strong>' + e(r.locator) + '</strong> · ' + e(r.speaker ?? '说话人未知') + ' · ' + e(r.businessTime ?? '业务时间未知') + '<p>' + e(r.text) + '</p></blockquote>').join('')
          + embedded.slice(0, 8).map(s => '<p><a class="button secondary" href="' + sourceLink(s.id) + '">查看此位置的图片 · ' + e(s.title) + '</a></p>').join('') : '')
        + (image ? '<p><a class="button secondary" target="_blank" rel="noopener" href="/investigation/image?run=' + e(run.id) + '&amp;source=' + e(selected.id) + '">查看原始分辨率图片</a></p>' : '')
        + '<details><summary>全部派生区域 · ' + selected.regions.length + '</summary>' + selected.regions.map(r => '<p>' + e(r.id) + ' · ' + e(r.text) + '</p>').join('') + '</details></section>'
    }
    body += '<section id="gaps"><h2>需要补充的文件与链接</h2><p>这里列出未读到或未读全的材料；补齐后重新整理，已有结果仍会保留。</p><p>非完整来源 ' + run.sources.filter(s => s.coverage !== 'complete').length + ' 份；未取得的附件本体 '
      + run.sources.reduce((n, s) => n + s.attachments.filter(a => !a.materialId).length, 0) + ' 项。</p>'
      + '<p class="muted">缺少附件或无法读取在线文档时，可先把可取得的文件本体放进资料目录，再点击“补充文件后，重新整理材料”。需要重新读取链接时，在高级选项中选择“重读有缺口的关联链接”；已有授权仍需有效。</p><a class="button secondary" href="#new-investigation">补充文件后，重新整理材料 ↑</a>'
      + '<details><summary>完整来源清单 · ' + run.sources.length + '</summary>' + run.sources.map(s => '<p><a href="/investigation?run=' + e(run.id) + '&amp;source=' + e(s.id) + '#source">' + e(s.title)
        + '</a> · ' + e(labels[s.coverage] ?? '局部读取') + ' · ' + s.regions.length + ' 区域<br><small>' + e(s.warnings.join('；')) + '</small></p>').join('') + '</details>'
      + '<details><summary>实际读取记录 · ' + run.reads.length + '</summary>' + run.reads.map(r => '<p>' + e(r.url ?? r.sourceId) + '<br>' + e(r.method) + ' · ' + e(r.coverage) + '<br>' + e(r.warnings.join('；')) + '</p>').join('') + '</details>'
      + '<details><summary>全部缺口 · ' + service.gaps(run).length + '</summary>' + service.gaps(run).map(g => '<p>' + e(g) + '</p>').join('') + '</details></section>'
  }
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>deepTacit · 分析文件和附件</title><style>'
    + '*{box-sizing:border-box}body{margin:0;background:#f3f5f8;color:#17263a;font:15px/1.7 -apple-system,BlinkMacSystemFont,sans-serif}main{max-width:1250px;margin:auto;padding:24px}nav{display:flex;gap:20px}a{color:#285fc5;text-decoration:none}h1{font-size:29px}h2{font-size:21px}h3{font-size:17px}.layout{display:grid;grid-template-columns:220px minmax(0,1fr);gap:22px}section{background:white;border:1px solid #dce3ed;border-radius:10px;padding:22px;margin:18px 0}.muted,small,.meta{color:#607084}.meta{font-size:12px;overflow-wrap:anywhere}.notice{background:#fff5df;padding:15px;border-left:3px solid #bd862b}.error{color:#a52e2e}label{display:block;margin:12px 0}input,select,textarea{width:100%;padding:9px;border:1px solid #cbd5e3;border-radius:5px;font:inherit}textarea{min-height:70px}input[type=checkbox]{width:auto}button{border:0;background:#285fc5;color:white;border-radius:5px;padding:10px 18px;cursor:pointer}.fields{display:grid;grid-template-columns:1fr 1fr;gap:16px}p,pre{white-space:pre-wrap;overflow-wrap:anywhere}pre{font:inherit;background:#f6f8fc;padding:15px}blockquote{border-left:3px solid #c4d5ed;margin:12px 0;padding:8px 15px;background:#f8faff}summary{cursor:pointer;color:#285fc5}details{margin:12px 0}.stages{padding-left:22px}.done{color:#247858}.current{font-weight:600;color:#285fc5}.finding{border-bottom:1px solid #dce3ed;padding:12px 0}.image{position:relative}.image img{width:100%;display:block}.box{position:absolute;border:2px solid #d33;background:#ff000015;pointer-events:none}@media(max-width:760px){.layout,.fields{grid-template-columns:1fr}main{padding:14px}}'
    + '.workflow{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:18px}.workflow a,.workflow span{font-size:12px;padding:10px 12px;border:1px solid #dce3ed;border-radius:6px;background:#fff}.workflow span{color:#68788c}.workflow [aria-current]{background:#285fc5;color:#fff}.usage-help{padding:12px 16px;background:#fff;border:1px solid #dce3ed;border-radius:8px}.usage-help li{margin:10px 0}@media(max-width:760px){.workflow{grid-template-columns:1fr 1fr}}html{scroll-padding-top:120px}section,[id]{scroll-margin-top:88px}nav{flex-wrap:wrap}article,aside{min-width:0}.hero{padding:18px;background:#edf4ff;border:1px solid #d3e2fa;border-radius:8px;margin:16px 0}.badge{font-weight:600;color:#234d85}.actions{display:flex;align-items:center;flex-wrap:wrap;gap:14px;margin:14px 0}.button{display:inline-flex;align-items:center;justify-content:center;background:#285fc5;color:white;border-radius:5px;padding:9px 14px}.button.secondary{background:transparent;color:#2456a8;border:1px solid #c3cddb}.button:hover{text-decoration:none}button,.button{font-size:12px;inline-size:fit-content;max-inline-size:100%}.section-nav{position:sticky;top:0;z-index:2;padding:10px 14px;background:#fffffff5;border:1px solid #dce3ed;border-radius:8px;gap:6px 16px}.section-nav a{padding:5px 0}.selected,[aria-current]{font-weight:600}.filter-chips a{background:#edf4ff;border:1px solid #d3e2fa;border-radius:18px;padding:4px 12px;max-width:100%;overflow-wrap:anywhere}.filter-chips{gap:8px}.empty-state{background:#f8faff;padding:16px;border-radius:8px}.technical{margin:8px 0}.technical summary{font-size:13px}a:hover{text-decoration:underline}:focus-visible{outline:3px solid #d69418;outline-offset:3px}button:disabled{opacity:.6;cursor:wait}summary{min-height:32px}input,select{min-height:42px}.image img{object-fit:contain}@media(max-width:760px){.section-nav{gap:4px 14px}.section-nav a{min-height:36px}.actions{gap:12px}.fields{gap:0}section{padding:16px}.button,button{min-height:44px}}'
    + '</style><script src="/investigation/status.js" defer></script></head><body><main>' + body + '</article></div></main></body></html>'
}
export const INVESTIGATION_SCRIPT = `
let edited=false;
const openAnchor=()=>{let id;try{id=decodeURIComponent(location.hash.slice(1));}catch{return;}
const target=document.getElementById(id);if(!target)return;
for(let node=target;node;node=node.parentElement){if(node instanceof HTMLDetailsElement)node.open=true;}
target.scrollIntoView?.({block:'start'});};
window.addEventListener('hashchange',openAnchor);openAnchor();
for(const form of document.querySelectorAll('form[action="/investigation/start"],form[action="/investigation/resume"]')){
 const mode=form.querySelector('select[name="mode"]'),button=form.querySelector('button[data-busy-label]');
 const update=()=>{if(button&&!form.dataset.submitting)button.textContent=mode.value==='model'?'生成业务分析（调用 AI）':form.action.endsWith('/start')?'读取并整理材料':'继续读取材料';};
 mode?.addEventListener('change',update);if(mode)update();
}

document.addEventListener('input',()=>{edited=true;});
document.addEventListener('submit',event=>{
  const form=event.target;
  if(!(form instanceof HTMLFormElement)||form.method!=='post'||form.action.endsWith('/export.zip')||event.defaultPrevented)return;
  if(form.dataset.submitting){event.preventDefault();return;}
  form.dataset.submitting='yes';
  for(const button of form.querySelectorAll('button:not([type="button"])')){
    button.dataset.originalLabel=button.textContent;button.textContent=button.dataset.busyLabel||'正在提交…';button.disabled=true;
  }
});
window.addEventListener('pageshow',()=>{
  for(const form of document.querySelectorAll('form[data-submitting]')){
    delete form.dataset.submitting;
    for(const button of form.querySelectorAll('button[data-original-label]')){button.textContent=button.dataset.originalLabel;button.disabled=false;delete button.dataset.originalLabel;}
  }
});
const n=document.querySelector('[data-investigation-run]');
if(n){
  const id=n.dataset.investigationRun;let count=0;
  const phases={inventory:'材料盘点',parse:'解析材料',investigate:'读取关联材料',analyze:'分段分析',reinvestigate:'补充调查',synthesize:'汇总分析',validate:'校验证据',publish:'发布候选成果'};
  const refresh=()=>{const a=document.createElement('a');a.href=location.href;a.textContent='刷新查看最新结果';n.append(' ',a);};
  const poll=async()=>{
    try{
      const r=await fetch('/investigation/status?run='+encodeURIComponent(id));if(!r.ok)throw new Error();const s=await r.json();
      n.textContent='当前：'+(phases[s.stage]||'处理中')+' · '+s.sources+'份材料 · '+s.calls+'次模型调用';
      if(['queued','running'].includes(s.status)&&count++<1800)setTimeout(poll,2000);
      else if(!edited)location.reload();
      else{n.textContent='调查状态已更新。你有未提交的输入，页面已保留。';refresh();}
    }catch{n.textContent='暂时无法更新进度，调查可能仍在后台运行。';refresh();}
  };poll();
}`
