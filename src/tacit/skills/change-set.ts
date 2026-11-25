/** Standardized downstream work derived from immutable Capability Bundle differences. */
import { z } from 'zod'
import { canonical, domainDigest } from '../domain/repository.ts'
import { CapabilityBundleSchema, type CapabilityBundle } from './capabilities.ts'

export const ChangeActionSchema = z.enum(['recheck', 'reevaluate', 'recompile', 'human_review'])
export type ChangeAction = z.infer<typeof ChangeActionSchema>
export const SkillChangeItemSchema = z.object({ targetType: z.enum(['capability', 'content', 'business_task', 'delivery', 'procedure']), targetId: z.string().min(1).max(200),
  actions: z.array(ChangeActionSchema).min(1), reason: z.string().min(1).max(1000), beforeDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  afterDigest: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict()
export const SkillChangeSetSchema = z.object({ schema: z.literal('deeptacit.skill-change-set.v1'), lineageId: z.string().regex(/^skill_[a-f0-9]{32}$/),
  fromCapabilityBundleRevisionId: z.string().min(1).optional(), toCapabilityBundleRevisionId: z.string().min(1),
  items: z.array(SkillChangeItemSchema), requiredActions: z.array(ChangeActionSchema), status: z.literal('open') }).strict()
export type SkillChangeSet = z.infer<typeof SkillChangeSetSchema>

const digest = (value: unknown) => domainDigest(value)
const actions = (...items: ChangeAction[]) => [...new Set(items)]

export function buildSkillChangeSet(previousRaw: unknown | undefined, nextRaw: unknown, fromRevisionId: string | undefined, toRevisionId: string): SkillChangeSet {
  const next = CapabilityBundleSchema.parse(nextRaw), previous = previousRaw === undefined ? undefined : CapabilityBundleSchema.parse(previousRaw)
  if (previous && previous.lineageId !== next.lineageId) throw new Error('Cannot compare Capability Bundles from different lineages')
  const items: z.infer<typeof SkillChangeItemSchema>[] = []
  if (!previous) items.push({ targetType: 'delivery', targetId: next.lineageId, actions: ['recompile'], reason: '首次生成 Capability Bundle，需要编译交付物。', afterDigest: digest(next) })
  const compare = <T extends { [key: string]: unknown }>(targetType: 'capability' | 'content' | 'business_task', before: T[], after: T[], key: keyof T, classify: (oldValue: T | undefined, newValue: T | undefined) => { actions: ChangeAction[]; reason: string }) => {
    const oldMap = new Map(before.map(value => [String(value[key]), value])), newMap = new Map(after.map(value => [String(value[key]), value]))
    for (const targetId of [...new Set([...oldMap.keys(), ...newMap.keys()])].sort()) {
      const oldValue = oldMap.get(targetId), newValue = newMap.get(targetId)
      if (oldValue && newValue && canonical(oldValue) === canonical(newValue)) continue
      const result = classify(oldValue, newValue)
      items.push({ targetType, targetId, actions: result.actions, reason: result.reason,
        ...(oldValue ? { beforeDigest: digest(oldValue) } : {}), ...(newValue ? { afterDigest: digest(newValue) } : {}) })
    }
  }
  if (previous) {
    const oldDelivery = new Map(previous.spec.delivery?.capabilities.map(item => [item.capabilityKey, item]) ?? [])
    const newDelivery = new Map(next.spec.delivery?.capabilities.map(item => [item.capabilityKey, item]) ?? [])
    for (const key of [...new Set([...oldDelivery.keys(), ...newDelivery.keys()])].sort()) {
      const scoped = (item: typeof next.spec.delivery, key: string) => item?.capabilities.find(capability => capability.capabilityKey === key)
        ? { contract: item.capabilities.find(capability => capability.capabilityKey === key),
          ...(item.methods ? { methods: item.methods.filter(method => method.capabilityKeys.includes(key)) } : {}) } : undefined
      const before = scoped(previous.spec.delivery, key), after = scoped(next.spec.delivery, key)
      if (canonical(before ?? null) !== canonical(after ?? null)) items.push({ targetType: 'delivery', targetId: key,
        actions: ['recheck', 'reevaluate', 'recompile', 'human_review'], reason: '用途、输入取得、缺口处理或成果模板发生变化，只重核受影响能力。',
        ...(before ? { beforeDigest: digest(before) } : {}), ...(after ? { afterDigest: digest(after) } : {}) })
    }
    if (canonical(previous.spec.procedure ?? null) !== canonical(next.spec.procedure ?? null)) {
      const oldFlows = new Map(previous.spec.procedure?.flows.map(flow => [flow.id, flow]) ?? [])
      const newFlows = new Map(next.spec.procedure?.flows.map(flow => [flow.id, flow]) ?? [])
      const oldMethods = previous.spec.procedure?.engineeringMethods ?? []
      const newMethods = next.spec.procedure?.engineeringMethods ?? []
      const methodsChanged = canonical(oldMethods) !== canonical(newMethods)
      for (const flowId of [...new Set([...oldFlows.keys(), ...newFlows.keys()])].sort()) {
        const before = oldFlows.get(flowId), after = newFlows.get(flowId)
        if (methodsChanged || canonical(before ?? null) !== canonical(after ?? null)) items.push({ targetType: 'procedure', targetId: flowId,
          actions: ['recheck', 'reevaluate', 'recompile', 'human_review'], reason: methodsChanged ? '规程引用的工程方法契约发生变化，需要重新核验方法适用性及行为。'
            : '业务规程的条件、分支、等待、升级、完成标准或行为路径发生变化。',
          ...(before ? { beforeDigest: digest(methodsChanged ? { flow: before, engineeringMethods: oldMethods } : before) } : {}),
          ...(after ? { afterDigest: digest(methodsChanged ? { flow: after, engineeringMethods: newMethods } : after) } : {}) })
      }
    }
    for (const rule of next.spec.rules) {
      const before = previous.spec.rules.find(item => item.id === rule.id)
      if (before && canonical(before) !== canonical(rule)) items.push({ targetType: 'content', targetId: rule.id,
        actions: ['recheck', 'reevaluate', 'recompile', 'human_review'], reason: '规则、来源论证或确切知识修订变化，必须重新核验。', beforeDigest: digest(before), afterDigest: digest(rule) })
    }
    compare('capability', previous.capabilities, next.capabilities, 'capabilityId', (before, after) => ({
      actions: actions('recheck', 'reevaluate', 'recompile'), reason: !before ? '新增能力。' : !after ? '移除能力。' : '能力契约、步骤或规则映射发生变化。' }))
    compare('content', previous.content, next.content, 'contentId', (before, after) => {
      const review = !before || !after || before.disposition !== after.disposition || after.disposition === 'needs_review' || after.disposition === 'rejected'
      return { actions: actions('recompile', ...(before?.kind === 'rule' || after?.kind === 'rule' ? ['recheck', 'reevaluate'] as ChangeAction[] : []), ...(review ? ['human_review'] as ChangeAction[] : [])),
        reason: !before ? '新增内容分流项。' : !after ? '移除内容分流项。' : before.disposition !== after.disposition ? `内容分流从 ${before.disposition} 变为 ${after.disposition}。` : '内容正文或映射变化。' }
    })
    compare('business_task', previous.businessTasks, next.businessTasks, 'taskId', (before, after) => {
      const gap = !after || after.status !== 'covered'
      return { actions: actions('reevaluate', 'recompile', ...(gap ? ['human_review'] as ChangeAction[] : [])),
        reason: !before ? '新增业务任务。' : !after ? '移除业务任务。' : before.status !== after.status ? `业务任务覆盖从 ${before.status} 变为 ${after.status}。` : '业务任务契约或能力映射变化。' }
    })
  }
  const requiredActions = (['recheck', 'reevaluate', 'recompile', 'human_review'] as const).filter(action => items.some(item => item.actions.includes(action)))
  return SkillChangeSetSchema.parse({ schema: 'deeptacit.skill-change-set.v1', lineageId: next.lineageId,
    ...(fromRevisionId ? { fromCapabilityBundleRevisionId: fromRevisionId } : {}), toCapabilityBundleRevisionId: toRevisionId,
    items, requiredActions, status: 'open' })
}
