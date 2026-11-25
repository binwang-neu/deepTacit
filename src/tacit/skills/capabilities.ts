/** Capability Bundle is the deterministic compilation truth derived from pinned business knowledge. */
import { z } from 'zod'
import { domainDigest } from '../domain/repository.ts'
import { SkillSpecSchema, type SkillSpec } from './contracts.ts'

const id = z.string().trim().min(1).max(200)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const stableId = (prefix: 'cap' | 'task' | 'content', lineageId: string, ...parts: string[]) =>
  `${prefix}_${domainDigest([lineageId, ...parts]).slice(0, prefix === 'cap' ? 32 : 24)}`

export const ContentDisposition = z.enum(['verified', 'reference', 'needs_review', 'rejected'])
export type ContentDisposition = z.infer<typeof ContentDisposition>
export const CapabilitySchema = z.object({
  capabilityId: z.string().regex(/^cap_[a-f0-9]{32}$/), lineageKey: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  title: z.string().trim().min(1).max(4000), ruleIds: z.array(z.string()).min(1).max(100),
  stepIds: z.array(z.string()).min(1).max(100), inputKeys: z.array(z.string()).max(30), outputKeys: z.array(z.string()).max(30),
  active: z.literal(true),
}).strict()
export type Capability = z.infer<typeof CapabilitySchema>

export const CapabilityContentSchema = z.object({
  contentId: z.string().regex(/^content_[a-f0-9]{24}$/), kind: z.enum(['rule', 'question', 'limitation', 'tool_dependency', 'excluded_scope']),
  sourceKey: z.string().min(1).max(200), disposition: ContentDisposition, text: z.string().trim().min(1).max(8000),
  capabilityIds: z.array(CapabilitySchema.shape.capabilityId).max(100), reason: z.string().trim().min(1).max(1000),
}).strict()
export type CapabilityContent = z.infer<typeof CapabilityContentSchema>

export const BusinessTaskSchema = z.object({
  taskId: z.string().regex(/^task_[a-f0-9]{24}$/), kind: z.enum(['applicability', 'rule', 'required_input', 'output', 'blocking_question']),
  sourceKey: z.string().min(1).max(200), title: z.string().trim().min(1).max(4000), required: z.boolean(),
  capabilityIds: z.array(CapabilitySchema.shape.capabilityId).max(100), status: z.enum(['covered', 'partial', 'uncovered', 'not_applicable']),
  reason: z.string().trim().min(1).max(1000),
}).strict()
export type BusinessTask = z.infer<typeof BusinessTaskSchema>

export const BusinessTaskCoverageSchema = z.object({
  schema: z.literal('deeptacit.business-task-coverage.v1'), total: z.number().int().min(1), covered: z.number().int().min(0),
  partial: z.number().int().min(0), uncovered: z.number().int().min(0), notApplicable: z.number().int().min(0),
  complete: z.boolean(), gapTaskIds: z.array(BusinessTaskSchema.shape.taskId),
}).strict().superRefine((audit, ctx) => {
  if (audit.total !== audit.covered + audit.partial + audit.uncovered + audit.notApplicable)
    ctx.addIssue({ code: 'custom', message: 'Business task coverage totals do not balance' })
  if (audit.complete !== (audit.partial === 0 && audit.uncovered === 0))
    ctx.addIssue({ code: 'custom', message: 'Business task coverage completeness is inconsistent' })
})
export type BusinessTaskCoverage = z.infer<typeof BusinessTaskCoverageSchema>

export const CapabilityBundleSchema = z.object({
  schema: z.literal('deeptacit.capability-bundle.v1'), lineageId: z.string().regex(/^skill_[a-f0-9]{32}$/),
  sourceSpecRevisionId: id, sourceSpecDigest: digest, spec: SkillSpecSchema,
  capabilities: z.array(CapabilitySchema).min(1).max(100), content: z.array(CapabilityContentSchema).min(1).max(1000),
  businessTasks: z.array(BusinessTaskSchema).min(1).max(1000), coverage: BusinessTaskCoverageSchema,
}).strict().superRefine((bundle, ctx) => {
  const capabilityIds = bundle.capabilities.map(item => item.capabilityId)
  if (new Set(capabilityIds).size !== capabilityIds.length)
    ctx.addIssue({ code: 'custom', path: ['capabilities'], message: 'Duplicate capability identifiers' })
  const known = new Set(capabilityIds)
  for (const [group, items] of [['content', bundle.content], ['businessTasks', bundle.businessTasks]] as const)
    for (const [index, item] of items.entries()) if (item.capabilityIds.some(capabilityId => !known.has(capabilityId)))
      ctx.addIssue({ code: 'custom', path: [group, index, 'capabilityIds'], message: 'Unknown capability reference' })
  const contentIds = bundle.content.map(item => item.contentId), taskIds = bundle.businessTasks.map(item => item.taskId)
  if (new Set(contentIds).size !== contentIds.length) ctx.addIssue({ code: 'custom', path: ['content'], message: 'Duplicate content identifiers' })
  if (new Set(taskIds).size !== taskIds.length) ctx.addIssue({ code: 'custom', path: ['businessTasks'], message: 'Duplicate task identifiers' })
  if (domainDigest(bundle.spec) !== bundle.sourceSpecDigest)
    ctx.addIssue({ code: 'custom', path: ['sourceSpecDigest'], message: 'Capability Bundle does not match its source SkillSpec' })
  const gaps = bundle.businessTasks.filter(item => item.status === 'partial' || item.status === 'uncovered').map(item => item.taskId).sort()
  if (JSON.stringify(gaps) !== JSON.stringify([...bundle.coverage.gapTaskIds].sort()))
    ctx.addIssue({ code: 'custom', path: ['coverage', 'gapTaskIds'], message: 'Coverage gaps do not match business tasks' })
})
export type CapabilityBundle = z.infer<typeof CapabilityBundleSchema>
export const capabilityBundleDigest = (bundle: CapabilityBundle) => domainDigest(CapabilityBundleSchema.parse(bundle))

/** Stable IDs are based on explicit lineage plus author-maintained step keys, never names, titles, or packaging mode. */
export function buildCapabilityBundle(raw: unknown, lineageId: string, sourceSpecRevisionId: string): CapabilityBundle {
  const spec = SkillSpecSchema.parse(raw), discoveryPolicy = spec.schema === 'deeptacit.skill-spec.v3'
  if (!/^skill_[a-f0-9]{32}$/.test(lineageId)) throw new Error('Invalid skill lineage ID')
  const capabilities: Capability[] = spec.steps.map((step, index) => ({
    capabilityId: stableId('cap', lineageId, 'step', step.id), lineageKey: step.id, title: step.instruction,
    ruleIds: [...step.ruleIds], stepIds: [step.id], inputKeys: [...new Set([...step.inputKeys,
      ...spec.questions.filter(question => discoveryPolicy ? question.impact!.capabilityKeys.includes(step.id) : !question.ruleIds.length || question.ruleIds.some(id => step.ruleIds.includes(id)))
        .flatMap(question => question.inputKey ? [question.inputKey] : [])])],
    outputKeys: step.outputKeys ?? (index === spec.steps.length - 1 ? spec.outputs.map(item => item.key) : []), active: true,
  }))
  const byRule = (ruleId: string) => capabilities.filter(item => item.ruleIds.includes(ruleId)).map(item => item.capabilityId)
  const byInput = (inputKey: string) => capabilities.filter(item => item.inputKeys.includes(inputKey)).map(item => item.capabilityId)
  const all = capabilities.map(item => item.capabilityId)
  const content: CapabilityContent[] = [
    ...spec.rules.map(rule => ({ contentId: stableId('content', lineageId, 'rule', rule.id), kind: 'rule' as const, sourceKey: rule.id,
      disposition: discoveryPolicy ? 'reference' as const : rule.nature === 'evidence_based' ? 'verified' as const : 'needs_review' as const,
      text: `${rule.condition}\n${rule.instruction}`, capabilityIds: byRule(rule.id),
      reason: discoveryPolicy ? '结构化候选；产生方式不决定支持程度，等待独立核验。' : rule.nature === 'evidence_based' ? '规则绑定了所选知识与精确原件引文；仍需独立核验。' : '规则来自推断，进入人工复核流。' })),
    ...spec.questions.map(question => ({ contentId: stableId('content', lineageId, 'question', question.id), kind: 'question' as const, sourceKey: question.id,
      disposition: (discoveryPolicy ? !['runtime', 'release'].includes(question.impact!.resolution) : question.blocking) ? 'needs_review' as const : 'reference' as const, text: `${question.question}\n${question.reason}`,
      capabilityIds: discoveryPolicy ? capabilities.filter(item => question.impact!.capabilityKeys.includes(item.lineageKey)).map(item => item.capabilityId) : question.ruleIds.length ? [...new Set(question.ruleIds.flatMap(byRule))] : all, reason: discoveryPolicy ? '缺口限定于声明且经程序检查的能力与路径；独立核验确认其边界。' : question.blocking ? '阻断问题必须在晋级或发布前解决。' : '非阻断追问作为运行时参考。' })),
    ...spec.limitations.map((limitation, index) => ({ contentId: stableId('content', lineageId, 'limitation', String(index)), kind: 'limitation' as const,
      sourceKey: `limitation-${index + 1}`, disposition: 'reference' as const, text: limitation, capabilityIds: all, reason: '限制条件保留为运行时参考。' })),
    ...spec.toolDependencies.map(tool => ({ contentId: stableId('content', lineageId, 'tool', tool.name), kind: 'tool_dependency' as const, sourceKey: tool.name,
      disposition: tool.required ? 'needs_review' as const : 'reference' as const, text: tool.reason, capabilityIds: all,
      reason: tool.required ? '必需工具只作声明，不授予权限，发布前需验证可用性。' : '可选工具仅作能力参考。' })),
    ...spec.notApplicableTo.map((scope, index) => ({ contentId: stableId('content', lineageId, 'excluded', String(index)), kind: 'excluded_scope' as const,
      sourceKey: `excluded-${index + 1}`, disposition: 'rejected' as const, text: scope, capabilityIds: [], reason: '明确排除的业务范围不进入可交付能力。' })),
  ]
  const businessTasks: BusinessTask[] = [
    ...spec.appliesTo.map((title, index) => ({ taskId: stableId('task', lineageId, 'applicability', String(index)), kind: 'applicability' as const,
      sourceKey: `applies-to-${index + 1}`, title, required: true, capabilityIds: all, status: all.length ? 'covered' as const : 'uncovered' as const,
      reason: all.length ? '适用场景由完整能力链覆盖。' : '没有活动能力覆盖该适用场景。' })),
    ...spec.rules.map(rule => { const capabilityIds = byRule(rule.id); return { taskId: stableId('task', lineageId, 'rule', rule.id), kind: 'rule' as const,
      sourceKey: rule.id, title: rule.instruction, required: true, capabilityIds, status: capabilityIds.length ? 'covered' as const : 'uncovered' as const,
      reason: capabilityIds.length ? '规则已映射到工作步骤能力。' : '规则未映射到任何活动能力。' } }),
    ...spec.inputs.filter(input => input.required).map(input => { const capabilityIds = byInput(input.key); return {
      taskId: stableId('task', lineageId, 'input', input.key), kind: 'required_input' as const, sourceKey: input.key, title: input.description,
      required: true, capabilityIds, status: capabilityIds.length ? 'covered' as const : 'uncovered' as const,
      reason: capabilityIds.length ? '必填输入已被工作步骤消费。' : '必填输入未被任何工作步骤消费。' } }),
    ...spec.outputs.map(output => ({ taskId: stableId('task', lineageId, 'output', output.key), kind: 'output' as const, sourceKey: output.key,
      title: output.description, required: output.required, capabilityIds: capabilities.filter(item => item.outputKeys.includes(output.key)).map(item => item.capabilityId), status: capabilities.some(item => item.outputKeys.includes(output.key)) ? 'covered' as const : 'uncovered' as const,
      reason: capabilities.some(item => item.outputKeys.includes(output.key)) ? '输出由显式契约指定的能力负责交付。' : '没有能力负责该输出。' })),
    ...spec.questions.filter(question => discoveryPolicy ? !['runtime', 'release'].includes(question.impact!.resolution) : question.blocking).map(question => { const capabilityIds = discoveryPolicy ? capabilities.filter(item => question.impact!.capabilityKeys.includes(item.lineageKey)).map(item => item.capabilityId) : question.ruleIds.length ? [...new Set(question.ruleIds.flatMap(byRule))] : all; return {
      taskId: stableId('task', lineageId, 'question', question.id), kind: 'blocking_question' as const, sourceKey: question.id, title: question.question,
      required: true, capabilityIds, status: capabilityIds.length ? 'partial' as const : 'uncovered' as const,
      reason: capabilityIds.length ? discoveryPolicy ? '缺口仅影响声明能力；先定向调查，无法恢复的核心语义等待有依据的新修订。' : '阻断问题已关联能力，但仍需人工解决。' : '阻断问题未关联可处理能力。' } }),
  ]
  const count = (status: BusinessTask['status']) => businessTasks.filter(item => item.status === status).length
  const partial = count('partial'), uncovered = count('uncovered')
  return CapabilityBundleSchema.parse({ schema: 'deeptacit.capability-bundle.v1', lineageId, sourceSpecRevisionId,
    sourceSpecDigest: domainDigest(spec), spec, capabilities, content, businessTasks,
    coverage: { schema: 'deeptacit.business-task-coverage.v1', total: businessTasks.length, covered: count('covered'), partial, uncovered,
      notApplicable: count('not_applicable'), complete: partial === 0 && uncovered === 0,
      gapTaskIds: businessTasks.filter(item => item.status === 'partial' || item.status === 'uncovered').map(item => item.taskId).sort() } })
}
