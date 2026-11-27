import { workSkillSection } from './skill-view.ts'
/** Small server-rendered work context view inside the existing workbench. */
import { randomUUID } from 'node:crypto'
import { escape as e } from '../page.ts'
import type { DomainRepository } from '../domain/repository.ts'
import { workGraph } from './repository.ts'
import { workCanvasView } from './canvas-view.ts'
import { revalidationObjective, revalidationTarget } from '../domain/revalidation.ts'
import { WORKBENCH } from '../platform-navigation.ts'

const hidden = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${e(value)}">`
function revalidationForm(repository: DomainRepository, caseId: string, token: string, revisionId: string, blockedReason?: string) {
  let target: ReturnType<typeof revalidationTarget>
  try { target = revalidationTarget(repository, caseId, revisionId) }
  catch {
    const results = WORKBENCH + '?' + new URLSearchParams({ case: caseId, view: 'results' }) + '#change-impact'
    return '<article id="work-revalidation"><h2>复核目标已变化</h2><p>请从受影响结果中重新选择当前修订。</p><a href="' + e(results) + '">查看受影响结果 →</a></article>'
  }
  const alreadySubmitted = !target.retry && (target.resultRevisionId || ['queued', 'running', 'verifying'].includes(target.status))
  const progress = WORKBENCH + '?' + new URLSearchParams({ case: caseId, view: 'progress' })
  const current = repository.latest(caseId, caseId)!
  return '<article id="work-revalidation"><h2>' + e(target.title) + '</h2><p class="meta">' + e(target.label) + ' · 当前修订 r' + target.revision + '</p>' +
    (blockedReason ? '<p class="notice">' + e(blockedReason) + '</p>' :
      alreadySubmitted ? '<p>' + e(target.statusReason) + '</p><a data-tacit-drawer="当前工作" href="' + e(progress) + '">查看复核进度 →</a>' :
      '<p>提交后，DT 会使用当前授权材料复核这项结果。如有新修订，将交给独立核验。运行时会调用 AI 并计量用量。</p>' +
      '<form method="post" action="/tacit/work-graph/tasks">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('expectedRevision', current.revision) +
      hidden('purpose', 'build_work_graph') + hidden('revalidationRevisionId', target.revisionId) +
      (target.retry ? hidden('retryFromResultId', target.retry.previousResultId) : '') +
      '<details><summary>查看复核原因与范围</summary><label>本次目标和待核查范围<textarea name="note" maxlength="6000" rows="6">' + e(revalidationObjective(target).slice(0, 6000)) + '</textarea></label></details>' +
      '<button type="submit">提交此项复核（调用 AI）</button></form>') + '</article>'
}
export function workGraphSection(repository: DomainRepository, caseId: string, token: string, params: URLSearchParams, revalidationBlockedReason?: string) {
  if (params.has('recheck')) return revalidationForm(repository, caseId, token, params.get('recheck')!, revalidationBlockedReason)
  const current = repository.latest(caseId, caseId)!, rawPage = Number(params.get('page') ?? 1)
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1
  const graph = workGraph(repository, caseId, { ...(params.get('trace') ? { trace: params.get('trace') } : {}),
    ...(params.get('asOf') ? { asOf: params.get('asOf') } : {}), offset: (page - 1) * 30, limit: 30 })
  const revisions = repository.revisions(caseId), latest = new Map(revisions.map(item => [item.objectId, item]))
  const candidates = [...latest.values()].filter(item => item.kind === 'skill_candidate' &&
    (repository.revision((item.value as { requestRevisionId: string }).requestRevisionId)?.value as { pilot?: string })?.pilot)
  return '<article id="work-context"><h2>工作上下文</h2><p>分别还原需求演变和真实验收经过。材料明示、推断、AI 核验与人工确认分别保留；未知不自动补齐。</p>' +
    '<p>共 ' + graph.total + ' 条' + (graph.historical ? '历史时点' : '当前') + '图谱记录。画布同时展示本页相关知识与确切证据材料，不代表全库覆盖。</p>' +
    '<details class="wg-query"><summary>按业务轨迹或历史时点筛选</summary>' +
    '<form method="get" action="/tacit/workbench">' + hidden('case', caseId) + hidden('view', 'work') +
    '<label>业务轨迹 ID<input name="trace" value="' + e(params.get('trace') ?? '') + '"></label><label>历史时点（ISO 时间，留空查当前）<input name="asOf" value="' + e(params.get('asOf') ?? '') + '"></label><p class="meta">历史时点按知识记录时间查询，不推断规则生效日期。</p><button class="secondary">查询（不调用 AI）</button></form></details>' +
    workCanvasView(repository, graph, params) +
    '<div class="wb-actions">' + (page > 1 ? '<a href="/tacit/workbench?' + e(new URLSearchParams({ case: caseId, view: 'work', page: String(page - 1), graphView: params.get('graphView') === 'list' ? 'list' : 'canvas', ...(params.get('trace') ? { trace: params.get('trace')! } : {}), asOf: graph.asOf })) + '#work-context">上一页</a>' : '') +
    (graph.nextOffset !== null ? '<a href="/tacit/workbench?' + e(new URLSearchParams({ case: caseId, view: 'work', page: String(page + 1), graphView: params.get('graphView') === 'list' ? 'list' : 'canvas', ...(params.get('trace') ? { trace: params.get('trace')! } : {}), asOf: graph.asOf })) + '#work-context">下一页</a>' : '') + '</div>' +
    '<details id="work-revalidation"><summary>发起新的调查或业务检查（调用 AI）</summary>' +
    '<form method="post" action="/tacit/work-graph/tasks">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('expectedRevision', current.revision) +
    '<label>本次工作<select name="purpose"><option value="build_work_graph">构建业务轨迹与决策依据</option><option value="acceptance_precheck">验收前辅助检查</option><option value="implementation_audit">需求与实施核对</option></select></label>' +
    '<label>本次目标和待核查范围<textarea name="note" maxlength="6000" placeholder="说明本次验收阶段、批次、轮次及需核对的问题；缺少原件请先添加材料。"></textarea></label><p class="muted">仅打开此表单不会调用 AI。提交会使用本事项已有授权材料并计量模型用量；缺少原件时请先补充材料。</p><button>提交工作（调用 AI）</button></form></details></article>' +
    workSkillSection(repository, caseId, token) +
    '<article><h2>集成电路验收试点 · 最终业务审阅</h2><p>以下要求仅用于此前试点候选：正式发布前须分别提供三个真实验收实例和三个真实实施核对事项，以及对应真实模型试用、耗时和人工修订记录。专家仅在此阶段参与。</p>' +
    candidates.map(candidate => {
      const trials = revisions.filter(item => item.kind === 'skill_trial' && (item.value as { candidateRevisionId?: string; mode?: string }).candidateRevisionId === candidate.id
        && (item.value as { mode?: string }).mode === 'loaded')
      const suites = revisions.filter(item => item.kind === 'skill_suite' && (item.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id)
      const examples = Array.from({ length: 6 }, (_, index) => {
        const acceptance = index < 3
        const traces = [...latest.values()].filter(item => item.kind === 'work_trace' && (item.value as { traceType: string }).traceType === (acceptance ? 'acceptance_instance' : 'requirement_evolution'))
        const field = (name: string) => 'example-' + index + '-' + name
        return '<details><summary>' + (acceptance ? '实际验收实例 ' + (index + 1) : '需求实施事项 ' + (index - 2)) + '</summary><label>业务轨迹<select name="' + field('trace') + '"><option value="">尚未具备</option>' + traces.map(trace => '<option value="' + e(trace.id) + '">' + e((trace.value as { title: string }).title) + ' · r' + trace.revision + '</option>').join('') + '</select></label>' +
          '<label>本技能的实际试用输出<select name="' + field('trial') + '"><option value="">尚未试用</option>' + trials.map(trial => '<option value="' + e(trial.id) + '">' + e(trial.at) + ' · ' + e(trial.id.slice(-12)) + '</option>').join('') + '</select></label>' +
          '<label><input type="checkbox" name="' + field('usable') + '" value="true">判断正确、建议可执行，业务可用</label>' +
          [['criticalErrors', '关键业务错误数'], ['withoutSkillMs', '未使用 Skill 耗时（毫秒）'], ['withSkillMs', '使用 Skill 耗时（毫秒）'], ['manualEditsBefore', '原方式人工修订次数'], ['manualEditsAfter', '使用 Skill 人工修订次数']].map(([name, label]) => '<label>' + label + '<input type="number" min="0" step="1" name="' + field(name!) + '"></label>').join('') +
          [['omissions', '遗漏项（每行一项，没有则留空）'], ['falsePositives', '误报项（每行一项，没有则留空）'], ['explanation', '本实例的原件、正确性及可用性审阅依据']].map(([name, label]) => '<label>' + label + '<textarea name="' + field(name!) + '" maxlength="4000"></textarea></label>').join('') + '</details>'
      }).join('')
      return '<details><summary>审阅技能候选 ' + e(candidate.id) + '</summary><form method="post" action="/tacit/work-graph/pilot-review">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('candidateRevisionId', candidate.id) + hidden('expectedDigest', candidate.digest) + hidden('expectedRevision', repository.latest(caseId, 'work-pilot-review-' + candidate.id)?.revision ?? 0) +
        '<label>决定<select name="decision"><option value="needs_evidence">需补充依据</option><option value="reject">驳回</option><option value="approve">确认业务可用</option></select></label>' +
        '<label>对应的冻结评测<select name="evaluationSuiteRevisionId"><option value="">尚无可审阅评测</option>' + suites.map(suite => '<option value="' + e(suite.id) + '">' + e(suite.at) + ' · ' + e(suite.id.slice(-12)) + '</option>').join('') + '</select></label>' +
        '<label><input type="checkbox" name="referenceAnswersReviewed" value="true">我已核对该评测的暂定参考答案与实际评分</label>' + examples +
        '<label>总体审阅依据<textarea name="reason" required maxlength="4000"></textarea></label><button>签署最终审阅</button></form></details>'
    }).join('') + '</article>'
}
