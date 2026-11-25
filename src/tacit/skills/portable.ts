/** Consumer-facing rendering only; author isolation and execution history stay in the host. */
import type { SkillSpec } from './contracts.ts'
import { canonical } from '../domain/repository.ts'
import { EVIDENCE_DELIVERY_POLICY } from './deliverables.ts'
export function portableDescription(spec: SkillSpec) {
  if (spec.delivery?.schema !== EVIDENCE_DELIVERY_POLICY) return spec.description
  return [spec.description, ...spec.delivery.capabilities.map(item =>
    `适用任务：${item.selection!.tasks.join('、')}；输入：${item.selection!.inputFeatures.join('、')}；交付：${item.selection!.expectedOutcomes.join('、')}；不适用：${item.selection!.notApplicable.join('、')}`)].join('\n')
}

export function portableEntry(spec: SkillSpec) {
  if (spec.delivery?.schema === EVIDENCE_DELIVERY_POLICY) return evidenceEntry(spec)
  return [`# ${spec.title}`, spec.purpose,
    '1. 检查消费者当前实际可用的读取、检索、图像、视频取帧及文件编辑工具和授权范围，盘点本次材料。历史工具故障和其他运行记录不代表当前环境状态。',
    '2. 按任务选择下方用途，执行[通用工作方法](references/work-methods.md)及[对应操作](references/operations.md)。需要领域判断时，逐条匹配[领域规则](references/business-rules.md)的对象、阶段及版本；不匹配或未知只限制对应判断。',
    ...spec.delivery!.capabilities.map(item => `- ${item.capabilityKey}（${item.use}）：${item.purpose}`),
    '3. 填写[成果与自验收表](templates/deliverables.md)，交出用户要求的实际文件。已有内容继续完成，未知、冲突和例外逐项记录；不得补造事实、审计、执行或批准。',
    '按需回查：[例外及局部缺口](references/exceptions.md) · [来源与版本](provenance/rule-refs.json) · [消费者适配](references/workbuddy.md)。内部规程、修订与诊断不作为业务交付格式。',
    '辅助方法不授予业务系统权限；正式认证、执行及批准需对应真实依据与权限。', ''].join('\n\n')
}
function evidenceEntry(spec: SkillSpec) {
  return [`# ${spec.title}`, spec.purpose, '## 何时选择本技能',
    ...spec.delivery!.capabilities.map(item => [`### ${item.capabilityKey}（${item.use}）`,
      `典型任务：${item.selection!.tasks.join('；')}`, `输入特征：${item.selection!.inputFeatures.join('；')}`,
      `预期成果：${item.selection!.expectedOutcomes.join('；')}`, `不适用：${item.selection!.notApplicable.join('；')}`,
      `必要资源：读取本能力的[方法、取证、操作及模板](references/capability-${item.capabilityKey}.md)。完整索引按需回查：[对应操作](references/operations.md#${item.capabilityKey})、[取证与结论边界](references/evidence-plan.md#${item.capabilityKey})和[成果模板](templates/deliverables.md)。`,
      `通用方法：${spec.delivery!.methods!.filter(method => method.capabilityKeys.includes(item.capabilityKey)).map(method => method.title).join('、')}，见[工作方法](references/work-methods.md)。`,
      `领域判断仅按本能力依赖逐条核读[业务规则](references/business-rules.md)：${spec.steps.find(step => step.id === item.capabilityKey)!.ruleIds.join('、')}。核对对象、阶段、版本及事实前提；只看到标题不能算已应用规则。`,
    ].join('\n\n')),
    '## 执行和交付',
    '检查当前消费者实际工具、权限和材料。在授权范围内主动寻找关键原件，固定来源与版本后继续核读；无权限或取得失败则记录具体原因，只限制相关结论。不要继承作者环境和历史运行状态。',
    '执行列空白不证明未开始；节点编号不证明流程顺序；来源字段非空不证明制度依据齐备。按取证计划核对覆盖、连接和原件条款，无法确认时仅表述未见记录、顺序未知或依据待核。',
    '按选定能力填写正文、表格、原行样例及自验收表，交付用户要求的文件。局部未知不停止其他可完成交付，不编造事实、权限、真实执行或批准。',
    '按需回查：[例外](references/exceptions.md) · [来源及版本](provenance/rule-refs.json) · [消费者适配](references/workbuddy.md)。来源定位和读取记录须能回查实际使用的内容；本包不授予系统权限。', ''].join('\n\n')
}
export function portableRules(spec: SkillSpec) {
  return ['# 领域规则', '按业务对象、流程阶段、适用版本逐条匹配。文件名、发送时间和其他对象的记录不足以决定适用性；未知只限制对应判断。通用方法见 work-methods.md。',
    ...spec.rules.map(rule => [`## ${rule.id}`, `性质：${rule.nature === 'inference' ? '推断，须核对事实前提' : '依据业务材料提炼'}`,
      '适用范围：' + canonical(rule.sourceScopes ?? spec.scope), `条件：${rule.condition}`, `处理：${rule.instruction}`,
      ...(rule.exceptions.length ? ['例外：\n' + rule.exceptions.map(item => '- ' + item).join('\n')] : []),
      '<details><summary>来源定位与修订</summary>\n',
      ...(rule.evidenceSources ?? []).map(source => `${source.title} · ${source.locator}\n\n${source.quote}`),
      '完整引用及推断前提见 [rule-refs.json](../provenance/rule-refs.json)。\n</details>',
    ].join('\n\n')), ''].join('\n\n')
}

export function portableExceptions(spec: SkillSpec) {
  return ['# 例外与局部未知',
    ...spec.questions.map(question => [`## ${question.id}`, question.question, question.reason,
      ...(question.impact ? [`仅影响能力：${question.impact.capabilityKeys.join('、')}。先核对当前授权材料；只限制对应判断，已有成果继续交付。`,
        '<details><summary>对应路径和已有调查记录</summary>\n\n' + canonical(question.impact) + '\n\n</details>'] : []),
    ].join('\n\n')),
    '<details><summary>适用范围和限制</summary>\n',
    '适用：\n' + spec.appliesTo.map(value => '- ' + value).join('\n'),
    '不适用：\n' + spec.notApplicableTo.map(value => '- ' + value).join('\n'),
    spec.limitations.map(value => '- ' + value).join('\n'), '\n</details>', ''].join('\n\n')
}
