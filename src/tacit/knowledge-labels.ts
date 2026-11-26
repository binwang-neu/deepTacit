import type { Finding } from './execution/types.ts'

const labels: Record<Finding['kind'], string> = {
  requirement: '业务要求', proposal: '方案建议', decision: '业务决策', implementation_report: '执行陈述',
  business_retest: '业务复验', rule: '业务规则', conflict: '冲突待解', inference: '推断知识',
}

export function knowledgeKindLabel(kind: unknown): string {
  return typeof kind === 'string' && Object.hasOwn(labels, kind) ? labels[kind as Finding['kind']] : '业务知识'
}

export const knowledgeGraphLaneLabel = '知识、决策与关系'
