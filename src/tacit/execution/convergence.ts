/** Conservative candidate equivalence: normalize spelling, retain every citation and preserve conflicts. */
import { digest } from '../model.ts'
import { canonicalScope, normalize } from './understanding.ts'
import type { Finding, Output, Run } from './types.ts'
function identity(k: Finding): string {
  return digest([canonicalScope(k.scope), k.kind, normalize(k.statement).replace(/[\s，,。；;：:]/g, ''), k.relation, k.relatedKey])
}
export function consolidate(output: Output, parent?: Run): Output {
  const result = structuredClone(output), groups = new Map<string, Finding>(), aliases = new Map<string, string>()
  const prior = new Map((parent?.output?.knowledge ?? []).map(k => [identity(k), k]))
  const priorKeys = new Set(parent?.output?.knowledge.map(k => k.key) ?? [])
  result.knowledge.sort((a, b) => Number(priorKeys.has(b.key)) - Number(priorKeys.has(a.key)))
  for (const finding of result.knowledge) {
    const key = identity(finding), old = parent?.output?.knowledge.find(k => k.key === finding.key && identity(k) === key) ?? prior.get(key), representative = groups.get(key)
    const combined = representative ? Object.fromEntries((['citations', 'counterEvidence'] as const).map(field =>
      [field, [...new Map([...representative[field], ...finding[field]].map(c => [digest(c), c])).values()]])) : undefined
    if (representative && combined && Object.values(combined).every(c => c.length <= 20)) {
      aliases.set(finding.key, representative.key)
      for (const field of ['citations', 'counterEvidence'] as const)
        representative[field] = combined[field]!
      if (representative.uncertainty !== finding.uncertainty) representative.uncertainty = [...new Set([representative.uncertainty, finding.uncertainty])].join('；').slice(0, 2000)
    } else {
      if (!representative && old && !result.knowledge.some(k => k !== finding && k.key === old.key)) {
        aliases.set(finding.key, old.key); finding.key = old.key
      }
      // Keep an additional candidate if consolidation would exceed the citation contract.
      groups.set(representative ? key + ':' + finding.key : key, finding)
    }
  }
  result.knowledge = [...groups.values()]
  const resolve = (key: string) => { const seen = new Set<string>(); while (aliases.has(key) && !seen.has(key)) { seen.add(key); key = aliases.get(key)! } return key }
  for (const item of [...result.artifacts, ...result.questions]) item.findingKeys = [...new Set(item.findingKeys.map(resolve))]
  for (const k of result.knowledge) if (k.relatedKey) k.relatedKey = resolve(k.relatedKey)
  return result
}
