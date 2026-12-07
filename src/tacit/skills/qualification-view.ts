/** Presentation of the existing qualification projection. Admission remains in the domain commands. */
import { randomUUID } from 'node:crypto'
import { escape as e } from '../page.ts'
import type { DomainRevision } from '../domain/contracts.ts'
import type { DomainRepository } from '../domain/repository.ts'
import type { SkillSpec } from './contracts.ts'
import type { skillQualification } from './qualification.ts'

type Qualification = ReturnType<typeof skillQualification>
const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${e(value)}">`
const origin = { inference: '推导规则', evidence_based: '材料规则' }
const support = { supported: '独立核验支持', counterevidence: '存在反证', scope_unclear: '适用范围待核对', untested: '尚未获得独立支持' }
const resolution = { investigate: '继续调查', runtime: '进入相关路径时补充', capability: '限制对应能力', release: '正式发布前处理' }
const capabilityTitle = (spec: SkillSpec | undefined, key: string) => {
  const text = (spec?.steps.find(step => step.id === key)?.instruction ?? key).split('。')[0]!
  const chars = Array.from(text)
  return chars.length > 56 ? chars.slice(0, 56).join('') + '…' : text
}

export function qualificationSummary(qualification: Qualification, spec: SkillSpec): string {
  const available = qualification.capabilities.filter(item => item.restrictedTrial && qualification.realModelEvidence)
  return '<section class="wb-capability-qualification" aria-label="逐能力试用资格"><h3>哪些能力现在可以试用？</h3><p>' + available.length + '/' + qualification.capabilities.length +
    ' 项具备受限试用资格。诊断试用用于查找问题；受限试用只装载选中且获得支持的能力。两者都不代表正式发布或生产完成。</p>' +
    (!qualification.realModelEvidence ? '<p class="muted">尚无当前版本的真实模型独立核验依据，暂不能发起受限试用。</p>' : '') +
    qualification.capabilities.map(item => '<details><summary>' + e(capabilityTitle(spec, item.key)) + ' · ' +
      (item.restrictedTrial && qualification.realModelEvidence ? '可受限试用' : '仅可诊断试用') + '</summary><p class="meta">能力标识：' + e(item.key) + '</p>' +
      '<p>' + e(spec.steps.find(step => step.id === item.key)?.instruction ?? item.key) + '</p>' +
      item.rules.map(rule => '<p>' + e(rule.ruleId) + ' · ' + e(origin[rule.origin as keyof typeof origin] ?? rule.origin) + ' · ' + e(support[rule.support as keyof typeof support] ?? rule.support) + '</p>').join('') +
      item.blockers.map(reason => '<p class="notice">' + e(reason) + '</p>').join('') +
      item.gaps.map(gap => { const question = spec.questions.find(q => q.id === gap.id); return '<p><b>' + e(resolution[gap.impact?.resolution ?? 'investigate']) + '：</b>' + e(question?.question ?? gap.id) +
        (gap.impact ? '<br><span class="meta">影响能力：' + e(gap.impact.capabilityKeys.join('、')) + (gap.impact.pathIds.length ? '；路径：' + e(gap.impact.pathIds.join('、')) : '') + '</span>' : '') + '</p>' }).join('') + '</details>').join('') + '</section>'
}

export function skillTrialForms(repository: DomainRepository, caseId: string, candidate: DomainRevision, token: string, qualification?: Qualification, spec?: SkillSpec, compact = false): string {
  if (repository.readOnly()) return ''
  const traces = [...new Map(repository.revisions(caseId).filter(item => item.kind === 'work_trace').map(item => [item.objectId, item])).values()]
  const form = (purpose?: 'diagnostic' | 'restricted') => {
    const capabilities = qualification?.capabilities.filter(item => purpose !== 'restricted' || item.restrictedTrial && qualification.realModelEvidence) ?? []
    if (purpose === 'restricted' && !capabilities.length) return ''
    const title = purpose === 'restricted' ? '受限试用' : purpose === 'diagnostic' ? '诊断试用' : '独立试用'
    const scene = '<label>试用场景<textarea name="input" required maxlength="4000" placeholder="填写实际业务输入和已知条件；请勿放入标准答案"></textarea></label>'
    const choices = purpose ? '<fieldset><legend>选择本次' + title + '的能力（至少一项）</legend>' + capabilities.map(item =>
      '<label><input type="checkbox" name="capabilityKeys" value="' + e(item.key) + '" checked>' + e(capabilityTitle(spec, item.key)) + '</label>').join('') + '</fieldset>' : ''
    const options = '<label>关联真实业务轨迹（可选）<select name="workTraceRevisionId"><option value="">仅场景试用，不计入真实业务验收</option>' + traces.map(trace => '<option value="' + e(trace.id) + '">' + e((trace.value as { title: string }).title) + ' · r' + trace.revision + '</option>').join('') + '</select></label>' +
      '<label>试用方式<select name="mode"><option value="loaded">装载所选草案能力</option><option value="baseline">不装载技能（对照）</option></select></label>'
    return '<form method="post" action="/tacit/skills/trial" aria-label="' + title + '">' +
      hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('candidateRevisionId', candidate.id) + hidden('expectedDigest', candidate.digest) +
      (purpose ? hidden('purpose', purpose) : '') +
      (compact ? scene + '<details><summary>试用选项（可选）</summary>' + choices + options + '</details>'
        : choices + scene + options) +
      '<p class="muted">' + (compact ? '使用独立会话，记录模型用量和试用结果。' : '使用独立 Harness 会话并记录模型用量。当前无业务系统写入工具；结果为辅助输出，不代表真实业务完成或评测通过。') + '</p><button type="submit"' +
      (compact ? ' class="button primary">开始试用' : '>' + title + (purpose ? '所选能力' : '')) +
      '（调用 AI）</button></form>'
  }
  if (!qualification) return form()
  const restricted = form('restricted'), diagnostic = form('diagnostic')
  if (compact && !restricted) return '<p class="meta">诊断试用 · 该版本尚无具备受限试用资格的能力。</p>' + diagnostic
  return (compact ? '<p class="meta">受限试用 · 默认选择已具备资格的能力。</p>' : '') + restricted +
    '<details><summary>诊断试用：调查未通过的能力或进行对照</summary>' + diagnostic + '</details>'
}

/** Repeated HTML checkboxes must stay an array. Empty selection must never expand to the full package. */
export function skillTrialFormCommand(fields: URLSearchParams) {
  const raw: Record<string, unknown> = Object.fromEntries(fields)
  if (!raw.workTraceRevisionId) delete raw.workTraceRevisionId
  if (fields.has('purpose') || fields.has('capabilityKeys')) {
    const keys = fields.getAll('capabilityKeys')
    if (!keys.length) throw new Error('请选择至少一项试用能力；未提交试用任务。')
    raw.capabilityKeys = keys
  }
  return raw
}
