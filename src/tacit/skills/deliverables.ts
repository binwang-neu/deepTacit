/** Author-supplied business delivery contracts. Packaging never invents business content. */
import { z } from 'zod'
import { safeText } from '../data-policy.ts'

export const DELIVERY_POLICY = 'deeptacit.skill-delivery-contract.v1'
export const DELIVERY_COMPILER = 'deeptacit.skill-compiler.v4'
export const PORTABLE_DELIVERY_POLICY = 'deeptacit.skill-delivery-contract.v2'
export const PORTABLE_DELIVERY_COMPILER = 'deeptacit.skill-compiler.v5'
// New rendering must have a new identity; historical v4/v5 bundles remain reproducible.
export const EVIDENCE_DELIVERY_POLICY = 'deeptacit.skill-delivery-contract.v3'
export const EVIDENCE_DELIVERY_COMPILER = 'deeptacit.skill-compiler.v6'
export const DeliveryPolicy = z.enum([DELIVERY_POLICY, PORTABLE_DELIVERY_POLICY, EVIDENCE_DELIVERY_POLICY])
export const isPortablePolicy = (policy?: string) => [PORTABLE_DELIVERY_POLICY, EVIDENCE_DELIVERY_POLICY].includes(policy ?? '')
export const isPortableCompiler = (compiler: string) => [PORTABLE_DELIVERY_COMPILER, EVIDENCE_DELIVERY_COMPILER].includes(compiler)
export const isDeliveryCompiler = (compiler: string) => [DELIVERY_COMPILER, PORTABLE_DELIVERY_COMPILER, EVIDENCE_DELIVERY_COMPILER].includes(compiler)
export const deliveryCompiler = (policy: string) => policy === EVIDENCE_DELIVERY_POLICY ? EVIDENCE_DELIVERY_COMPILER : policy === PORTABLE_DELIVERY_POLICY ? PORTABLE_DELIVERY_COMPILER : DELIVERY_COMPILER
const key = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const text = z.string().trim().min(1).max(4000).refine(value => safeText(value) === value, 'Sensitive delivery content')
export const EvidenceRequirement = z.object({ id: key, inputKey: key, judgment: text,
  kind: z.enum(['policy_original', 'system_snapshot', 'execution_record', 'other']),
  requiredWhen: text,
  sources: z.array(z.object({ channel: z.enum(['authorized_materials', 'authorized_directory', 'authorized_messages', 'authorized_system']),
    search: text, identityAndVersion: text }).strict()).min(1).max(10),
  inspectAfterAcquire: z.array(text).min(1).max(20),
  states: z.array(z.enum(['field_filled', 'located', 'acquired', 'read', 'corroborated', 'conflict', 'unavailable', 'unknown'])).min(1),
  onFailure: text, affectedOutputKeys: z.array(key).min(1).max(30),
}).strict()
export const ConclusionRequirement = z.object({ id: key, judgment: text, evidenceIds: z.array(key).min(1).max(30),
  sufficientWhen: text, allowedWhenMissing: text, prohibitedInference: text, affectedOutputKeys: z.array(key).min(1).max(30) }).strict()
export const CapabilityDelivery = z.object({
  capabilityKey: key,
  use: z.enum(['interpretation', 'version_comparison', 'remediation', 'instance_check', 'certification', 'execution', 'approval']),
  purpose: text, boundaries: z.array(text).min(1).max(20),
  inputs: z.array(z.object({ inputKey: key, requiredWhen: text,
    acquisition: z.enum(['supplied_materials', 'authorized_search', 'runtime_instance', 'authorized_tool']),
    obtain: text, onMissing: z.enum(['search', 'mark_unknown_continue', 'limit_judgment', 'withhold_certification']),
    impact: text }).strict()).max(30),
  deliverables: z.array(z.object({ outputKey: key, title: text.max(160),
    format: z.enum(['markdown', 'table', 'text']), filenameHint: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/),
    fields: z.array(z.object({ key, label: text.max(160), fillFrom: text,
      inputKeys: z.array(key).max(30), ruleIds: z.array(key).min(1).max(20),
      unknownState: text }).strict()).min(1).max(40),
    acceptance: z.array(text).min(1).max(20),
  }).strict()).min(1).max(30),
  completion: z.array(text).min(1).max(20),
  selection: z.object({ tasks: z.array(text).min(1).max(10), inputFeatures: z.array(text).min(1).max(10),
    expectedOutcomes: z.array(text).min(1).max(10), notApplicable: z.array(text).min(1).max(10) }).strict().optional(),
  evidence: z.array(EvidenceRequirement).min(1).max(30).optional(),
  conclusions: z.array(ConclusionRequirement).min(1).max(30).optional(),
}).strict()
/** Reusable methods are author-supplied instructions, never evidence of customer policy. */
export const WorkMethod = z.object({ id: key, title: text.max(160), capabilityKeys: z.array(key).min(1).max(100),
  steps: z.array(z.object({ inspect: text, action: text, record: text }).strict()).min(1).max(20) }).strict()
export const SkillDeliveryContract = z.object({ schema: DeliveryPolicy,
  methods: z.array(WorkMethod).min(1).max(20).optional(),
  capabilities: z.array(CapabilityDelivery).min(1).max(100) }).strict().superRefine((value, ctx) => {
  if (isPortablePolicy(value.schema) && !value.methods?.length)
    ctx.addIssue({ code: 'custom', path: ['methods'], message: 'Portable delivery requires concrete reusable work methods' })
  if (value.schema === DELIVERY_POLICY && value.methods)
    ctx.addIssue({ code: 'custom', path: ['methods'], message: 'Work methods require a new v2 delivery request' })
  for (const [i, item] of value.capabilities.entries()) {
    const fields = ['selection', 'evidence', 'conclusions'] as const
    for (const field of fields) if (value.schema === EVIDENCE_DELIVERY_POLICY ? !item[field] : item[field] !== undefined)
      ctx.addIssue({ code: 'custom', path: ['capabilities', i, field], message: value.schema === EVIDENCE_DELIVERY_POLICY
        ? 'Evidence delivery requires selection, evidence and conclusion requirements' : 'Evidence requirements need a new v3 delivery request' })
  }
})
export type DeliveryContract = z.infer<typeof SkillDeliveryContract>

interface References {
  inputs: { key: string }[]; outputs: { key: string }[];
  steps: { id: string; inputKeys: string[]; outputKeys?: string[]; ruleIds: string[] }[];
  rules: { id: string }[]
}
/** Structural closure only. Independent review and real consumers still judge business sufficiency. */
export function deliveryReferenceErrors(contract: DeliveryContract, spec: References): string[] {
  const errors: string[] = [], seen = new Set<string>()
  for (const item of contract.capabilities) {
    const step = spec.steps.find(step => step.id === item.capabilityKey)
    if (!step || seen.has(item.capabilityKey)) { errors.push('Unknown or duplicate delivery capability: ' + item.capabilityKey); continue }
    seen.add(item.capabilityKey)
    const inputs = item.inputs.map(input => input.inputKey), outputs = item.deliverables.map(output => output.outputKey)
    if (new Set(inputs).size !== inputs.length || inputs.some(key => !step.inputKeys.includes(key)) || step.inputKeys.some(key => !inputs.includes(key)))
      errors.push('Delivery inputs must exactly match their capability: ' + step.id)
    if (new Set(outputs).size !== outputs.length || outputs.some(key => !step.outputKeys?.includes(key)) || step.outputKeys?.some(key => !outputs.includes(key)))
      errors.push('Delivery outputs must exactly match their capability: ' + step.id)
    for (const output of item.deliverables) {
      if (new Set(output.fields.map(field => field.key)).size !== output.fields.length) errors.push('Duplicate template fields: ' + output.outputKey)
      for (const field of output.fields) if (field.inputKeys.some(key => !inputs.includes(key)) || field.ruleIds.some(id => !step.ruleIds.includes(id)))
        errors.push('Template field has an unresolved input or rule: ' + field.key)
    }
    if (item.evidence) {
      const ids = item.evidence.map(evidence => evidence.id)
      if (new Set(ids).size !== ids.length) errors.push('Duplicate evidence requirement: ' + item.capabilityKey)
      for (const evidence of item.evidence) if (!inputs.includes(evidence.inputKey)
        || evidence.affectedOutputKeys.some(key => !outputs.includes(key))) errors.push('Unresolved evidence input or output: ' + evidence.id)
      const conclusions = item.conclusions ?? []
      if (new Set(conclusions.map(item => item.id)).size !== conclusions.length) errors.push('Duplicate conclusion requirement: ' + item.capabilityKey)
      for (const conclusion of conclusions) if (conclusion.evidenceIds.some(id => !ids.includes(id))
        || conclusion.affectedOutputKeys.some(key => !outputs.includes(key))) errors.push('Unresolved conclusion evidence or output: ' + conclusion.id)
      if (outputs.some(key => !conclusions.some(item => item.affectedOutputKeys.includes(key)))) errors.push('Every output needs conclusion boundaries: ' + item.capabilityKey)
    }
  }
  if (spec.steps.some(step => !seen.has(step.id))) errors.push('Every capability needs a delivery contract')
  if (contract.methods) {
    if (contract.capabilities.some(item => !contract.methods!.some(method => method.capabilityKeys.includes(item.capabilityKey))))
      errors.push('Every portable capability needs a reusable work method')
    if (new Set(contract.methods.map(method => method.id)).size !== contract.methods.length) errors.push('Duplicate work method')
    for (const method of contract.methods) if (new Set(method.capabilityKeys).size !== method.capabilityKeys.length
      || method.capabilityKeys.some(id => !seen.has(id))) errors.push('Work method has an unresolved capability: ' + method.id)
    // Only consumer-facing prose is checked. Immutable provenance retains original identities.
    const prose = JSON.stringify({ methods: contract.methods, capabilities: contract.capabilities })
    if (/call-[a-f0-9-]{20,}|worker-[a-f0-9]{20,}|tacit_skill_|作者.{0,20}(?:禁止|不得|不能|不读取|不访问)|(?:第\s*\d+\s*(?:版)?检查点|续接额度已用|模型请求仍在途)/i.test(prose))
      errors.push('Portable instructions must describe consumer tools and current materials, not author isolation or past runtime state')
  }
  return errors
}
export function subsetDelivery(contract: DeliveryContract | undefined, keys: string[]) {
  return contract ? { ...contract, capabilities: contract.capabilities.filter(item => keys.includes(item.capabilityKey)),
    ...(contract.methods ? { methods: contract.methods.filter(method => method.capabilityKeys.some(key => keys.includes(key)))
      .map(method => ({ ...method, capabilityKeys: method.capabilityKeys.filter(key => keys.includes(key)) })) } : {}) } : undefined
}
export const deliveryPaths = ['delivery/contract.json', 'references/operations.md', 'templates/deliverables.md', 'references/workbuddy.md']
const bullets = (items: string[]) => items.map(item => '- ' + item).join('\n')
export function renderDeliverables(contract: DeliveryContract) {
  if (isPortablePolicy(contract.schema)) return renderPortableTemplates(contract)
  return ['# 成果模板', '文件名和格式以用户当前交付要求为准；下面是业务内容模板，内部输出键只作追踪。不得把未知项填成已完成。',
    ...contract.capabilities.flatMap(item => item.deliverables.map(output => [
      `## ${output.title}（${item.capabilityKey} / ${output.outputKey}）`, `建议文件：${output.filenameHint}；形式：${output.format}`,
      ...output.fields.map(field => `### ${field.label}\n\n填写：${field.fillFrom}\n\n来源输入：${field.inputKeys.join('、') || '由规则推导'}；规则：${field.ruleIds.join('、')}\n\n未确定时填写：${field.unknownState}`),
      '### 验收要求', bullets(output.acceptance),
    ].join('\n\n'))), ''].join('\n\n')
}
const cell = (value: string) => value.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
function renderPortableTemplates(contract: DeliveryContract) {
  return ['# 可填写成果', '按当前任务选择表格并保存为所需文件；未知项填写明确状态和影响，不能填为已完成。',
    ...contract.capabilities.flatMap(item => item.deliverables.map(output => [
      `## ${output.title}`, `建议文件：${output.filenameHint}；按用户要求调整交付格式。`,
      '| ' + output.fields.map(field => cell(field.label)).join(' | ') + ' |',
      '| ' + output.fields.map(() => '---').join(' | ') + ' |',
      '| ' + output.fields.map(field => '待填写；未知时：' + cell(field.unknownState)).join(' | ') + ' |',
      '<details><summary>字段字典与填写来源</summary>\n',
      '| 字段 | 填写步骤与来源 | 未知状态 |', '| --- | --- | --- |',
      ...output.fields.map(field => `| ${cell(field.label)} | ${cell(field.fillFrom)}；输入：${cell(field.inputKeys.join('、'))}；规则：${cell(field.ruleIds.join('、'))} | ${cell(field.unknownState)} |`),
      '\n</details>', '### 自验收', '| 验收项 | 结果（满足／不满足／未核对） | 成果位置及依据 | 未完成影响与恢复条件 |',
      '| --- | --- | --- | --- |', ...output.acceptance.map(test => `| ${cell(test)} | 未核对 | 待填写 | 待填写 |`),
    ].join('\n'))), ''].join('\n\n')
}
export function renderWorkMethods(contract: DeliveryContract) {
  return ['# 通用工作方法', '这些步骤用于检查当前材料，不能作为客户制度或真实执行的证明。领域要求仅在对象、阶段和版本匹配时使用。',
    ...(contract.methods ?? []).map(method => [`## ${method.title}`, `适用能力：${method.capabilityKeys.join('、')}`,
      ...method.steps.map((step, index) => `${index + 1}. 核对：${step.inspect}\n   操作：${step.action}\n   记录：${step.record}`)].join('\n\n')), ''].join('\n\n')
}
export function renderOperations(contract: DeliveryContract, steps: { id: string; instruction: string }[]) {
  return ['# 按用途执行', '只核对当前用途的必要输入。先在已授权材料内检索、核对更正及反例；没有新信息时不要重复查询。局部未知只限制相应判断，继续完成有依据的交付。',
    ...contract.capabilities.map(item => [...(contract.schema === EVIDENCE_DELIVERY_POLICY ? [`<a id="${item.capabilityKey}"></a>`] : []), `## ${item.capabilityKey} / ${item.use}`, item.purpose, '### 适用边界', bullets(item.boundaries),
      '### 输入与缺口动作', ...item.inputs.map(input => `- ${input.inputKey}：仅在${input.requiredWhen}时需要；取得路径：${input.acquisition} / ${input.obtain}；缺失动作：${input.onMissing}；仅影响：${input.impact}`),
      ...(item.evidence ? ['### 取证与结论边界', '[逐项取证计划](evidence-plan.md#' + item.capabilityKey + ')；按当前授权渠道执行，取得后继续核读并记录回执。'] : []),
      '### 处理步骤', steps.find(step => step.id === item.capabilityKey)!.instruction,
      '### 应交付', bullets(item.deliverables.map(output => `${output.title}（逻辑键 ${output.outputKey}），按[成果模板](../templates/deliverables.md)填写。`)),
      '### 完成标准', bullets(item.completion),
    ].join('\n\n')), ''].join('\n\n')
}
export function renderEvidencePlan(contract: DeliveryContract) {
  return ['# 取证与结论边界',
    '在消费者实际授权内依次执行：提取材料中的编号、名称、版本和条款 → 检索授权材料/目录/关联消息或已核实系统接口 → 固定原件及来源父关联 → 核读正文、图片、表格 → 核对身份、版本、生效对象及更正 → 将回执和原文定位关联到具体判断。检索摘要仅用于定位，取得不等于核读；每次失败保留具体渠道、阶段和影响，不自动扩大权限。',
    '执行列空白只可记“未见记录”，须检查覆盖和空白原因后才能判断实际状态；编号跳变只可记“顺序待核”，须核同版连接、分支和条件；来源已填、原件已取得、已核读、条款已对应分别记录。局部缺口不停止其他可完成成果。',
    ...contract.capabilities.map(item => [`<a id="${item.capabilityKey}"></a>\n## ${item.capabilityKey}`,
      ...(item.evidence ?? []).map(evidence => [`### ${evidence.id}：${evidence.judgment}`,
        `仅在${evidence.requiredWhen}时需要；输入：${evidence.inputKey}；类型：${evidence.kind}`,
        ...evidence.sources.map(source => `- ${source.channel}：${source.search}；身份及版本：${source.identityAndVersion}`),
        '取得后核对：\n' + bullets(evidence.inspectAfterAcquire), `分别记录状态：${evidence.states.join('、')}`,
        `失败动作：${evidence.onFailure}；仅影响输出：${evidence.affectedOutputKeys.join('、')}`].join('\n\n')),
      ...(item.conclusions ?? []).map(conclusion => [`### ${conclusion.id}：${conclusion.judgment}`,
        `取证要求：${conclusion.evidenceIds.join('、')}；足够依据：${conclusion.sufficientWhen}`,
        `依据不足时允许表述：${conclusion.allowedWhenMissing}`, `禁止推断：${conclusion.prohibitedInference}`,
        `仅影响输出：${conclusion.affectedOutputKeys.join('、')}`].join('\n\n')),
    ].join('\n\n')), ''].join('\n\n')
}
export function capabilityResources(contract: DeliveryContract, steps: { id: string; instruction: string }[]) {
  if (contract.schema !== EVIDENCE_DELIVERY_POLICY) return []
  return contract.capabilities.map(item => {
    const selected = subsetDelivery(contract, [item.capabilityKey])!
    return { path: `references/capability-${item.capabilityKey}.md`, content: [renderOperations(selected, steps),
      renderWorkMethods(selected), renderEvidencePlan(selected), renderDeliverables(selected)].join('\n\n') }
  })
}
export const workbuddyAdapter = `# WorkBuddy 使用方式

将整个目录作为 Skill 装载，保留相对路径。SKILL.md 是入口，按所选能力读取 operations、业务规则及成果模板；依据及版本可在 provenance 中回查。

使用宿主实际提供的文件读取、检索、图像/表格核读和编辑工具处理用户授权材料。先确认工具存在及权限；本包不授予文件、网络、业务系统或审批权限。没有图像工具时不能声称核读过图片或会议画面；没有可写工具时返回可保存的正文并如实说明未生成文件。

优先交付用户要求的文件、名称和格式，将 Skill 模板作为内容结构。comparison 等内部逻辑键可映射到业务文档的相关章节或配套记录；不得用 DT 的 resultFields、procedureTrace 或提交 JSON 替代最终业务交付。只有 DT 隔离试验要求这些诊断字段时，另行记录。

解释条文、比较版本、编制整改规范时，不能强索尚未进入的真实批次和审核记录。局部版本、制度或执行证据缺失只限制对应真实性/认证结论，保留未知标记并交付已有依据的内容。不得编造来源、真实执行、审计完成或批准。
`
