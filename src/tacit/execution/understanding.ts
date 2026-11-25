/** Evidence-bound identity hints and event observations; neither establishes business truth. */
import { digest } from '../model.ts'
import type { Citation, Material, Output, Scope } from './types.ts'
export const ENGINE_VERSION = 'business-engine-2'
export const normalize = (v: string) => v.normalize('NFKC').trim().replace(/\s+/g, ' ')
const aliases: Record<string, string> = { IC: '集成电路', ic: '集成电路', 集成电路: '集成电路', IC生产: '集成电路生产', 'IC生产流程': '集成电路生产', 集成电路生产流程: '集成电路生产' }
export function canonicalScope(scope: Scope): Scope {
  return Object.fromEntries(Object.entries(scope).map(([key, value]) => {
    const text = /^(未知|不详|待确认|unknown|N\/A)$/i.test(normalize(value)) ? '' : normalize(value)
    return [key, key === 'node' ? text.toUpperCase().replace(/^([A-Z]+)-(\d+)/, '$1$2') : aliases[text] ?? text]
  })) as Scope
}
export function scopeHint(text: string): string {
  const product = /集成电路|\bIC\b/i.test(text) ? '集成电路' : /电源/.test(text) ? '电源' : ''
  const workflow = /科研/.test(text) ? '科研' : /生产/.test(text) ? '生产' : /销售/.test(text) ? '销售' : ''
  const process = product + workflow
  const version = /\bV\d+(?:\.\d+)*\b/i.exec(text)?.[0].toUpperCase() ?? ''
  const stage = /(采购|验收|检验试验|生产计划)(?:阶段|流程|环节)/.exec(text)?.[1] ?? ''
  return [process, stage, version].join('|')
}
export function topicHint(text: string): string {
  if (/参验|参与验收|实际验收人员/.test(text)) return '验收人员选择'
  if (/自动编号|自动生成.{0,4}编号|编号自动/.test(text)) return '自动编号'
  if (/正式报告|报告范本|验收报告/.test(text)) return '验收报告'
  return ''
}
export interface BusinessEvent {
  id: string; subjectKey: string; kind: string; description: string; scope: Scope;
  businessTimes: string[]; speakers: string[]; citations: Citation[]; outcome: 'reported' | 'passed' | 'failed' | 'unknown';
  predecessorKeys: string[]; temporalOrder: 'observed_time' | 'unknown'; verification: 'candidate'
}
export function businessEvents(output: Output, sources: Material[]): BusinessEvent[] {
  const events = output.knowledge.filter(k => ['requirement', 'proposal', 'decision', 'implementation_report', 'business_retest'].includes(k.kind)).map(k => {
    const regions = k.citations.flatMap(c => sources.find(s => s.id === c.sourceId)?.regions.filter(r => r.id === c.regionId) ?? [])
    const evidence = k.citations.map(c => c.quote).join('\n')
    const times = [...new Set(regions.flatMap(r => r.businessTime ? [r.businessTime] : []))]
    // A mention of successful retesting is still a candidate observation, never a publication approval.
    const outcome: BusinessEvent['outcome'] = k.kind === 'implementation_report' ? 'reported' : k.kind !== 'business_retest' ? 'unknown'
      : /未通过|不通过|失败|仍.{0,6}(异常|不行|有问题)/.test(evidence) ? 'failed'
        : /(?:尚未|没有|未|不|无法|能否|是否|待|需要|要求|计划|建议|如果|若|不代表|不能证明).{0,8}(?:复测|测试|验证)通过|(?:复测|测试|验证)通过.{0,3}[吗么？?]/.test(evidence) ? 'unknown'
          : /复测通过|测试通过|验证通过/.test(evidence) ? 'passed' : 'unknown'
    return { id: 'event-' + digest([k.key, k.kind, k.citations]), subjectKey: k.key, kind: k.kind, description: k.statement,
      scope: canonicalScope(k.scope), businessTimes: times, speakers: [...new Set(regions.flatMap(r => r.speaker ? [r.speaker] : []))],
      citations: k.citations, outcome, predecessorKeys: k.relatedKey ? [k.relatedKey] : [],
      temporalOrder: times.length === 1 ? 'observed_time' as const : 'unknown' as const, verification: 'candidate' as const }
  })
  return events.sort((a, b) => (a.businessTimes[0] ?? '\uffff').localeCompare(b.businessTimes[0] ?? '\uffff') || a.id.localeCompare(b.id))
}
/** An identity is evidence-local when all scope fields are unknown; empty scopes are never a universal entity. */
export function entityIdentity(scope: Scope, citations: Citation[]): string {
  const canonical = canonicalScope(scope)
  return digest([canonical, Object.values(canonical).some(Boolean) ? '' : citations.map(c => [c.sourceId, c.regionId]).sort()])
}
