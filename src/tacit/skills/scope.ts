/** Skill routing envelopes never replace the immutable applicability of individual rules. */
import type { Scope } from '../execution/types.ts'
import type { DomainRevision } from '../domain/contracts.ts'
import type { Finding } from '../execution/types.ts'

export function commonSkillScope(knowledge: DomainRevision[]): Scope {
  if (!knowledge.length) throw new Error('Skill scope requires selected knowledge')
  const scopes = knowledge.map(item => (item.value as Finding).scope)
  const fields = new Set(scopes.flatMap(scope => Object.keys(scope)))
  return Object.fromEntries([...fields].map(field => {
    const values = scopes.map(scope => scope[field as keyof Scope] ?? '')
    return [field, values.every(value => value === values[0]) ? values[0] : '']
  })) as Scope
}

export function scopeEnvelopeConflicts(envelope: Scope, original: Scope): boolean {
  return Object.entries(envelope).some(([field, value]) => !!value && original[field as keyof Scope] !== value)
}

export function skillScopeGuidance(knowledge: DomainRevision[]) {
  return { routingScope: commonSkillScope(knowledge),
    sourceScopes: knowledge.map(item => ({ knowledgeRevisionId: item.id, scope: (item.value as Finding).scope })),
    instruction: 'v3 总范围仅作路由：共同字段原样保留，不同流程/版本/节点的字段留空，不造合并流程名。sourceScopes 由服务端逐规则绑定；空字段不是通用授权。应用规则时逐项匹配其原始范围，未知进入对应追问/等待，冲突则不适用。single/pack 只影响包装。' }
}
