/** Deterministic evidence validation shared by legacy history and Harness domain tools. */
import { digest } from '../model.ts'
import { safeText } from '../data-policy.ts'
import { OutputSchema, type Citation, type Evidence, type Output, type Material, type KnowledgeRevision } from '../execution/types.ts'
export interface EvidenceContext { sources: Material[]; knowledge?: KnowledgeRevision[]; parentRunId?: string }
export function citationEvidence(citation: Citation, run: EvidenceContext, path = '/citation'): Evidence {
  const source = run.sources.find(s => s.id === citation.sourceId), region = source?.regions.find(r => r.id === citation.regionId)
  if (!source || !region || !citation.quote.trim() || !region.text.includes(citation.quote)
    || citation.quote.includes('敏感信息已遮蔽')) throw new Error('成果引用未匹配固定来源区域。' + safeText(JSON.stringify({
      path: path + (!source ? '/sourceId' : !region ? '/regionId' : '/quote'), sourceId: citation.sourceId, regionId: citation.regionId,
      category: !source ? 'unknown_authorized_source' : !region ? 'unknown_source_region' : 'quote_not_exact_or_redacted',
      nextRead: region ? { tool: 'tacit_read', sourceId: source!.id, regionId: region.id, offset: 0 }
        : { tool: 'tacit_materials', ...(source ? { sourceId: source.id } : {}), offset: 0, limit: 20 },
      correction: '读取确切原文后仅修正此引用；不能猜引文、从其他来源借用区域或弱化证据校验。',
    })))
  return { ...citation, id: 'evidence-' + digest(citation), sourceHash: source.hash, locator: region.locator,
    method: region.method === 'vision_model' ? 'vision-model-candidate' : source.kind === 'remote' ? 'remote-snapshot' : source.kind === 'docx' ? 'docx-structure' : 'parsed-material',
    needsReview: true }
}
export function validateOutput(raw: unknown, run: EvidenceContext, aggregate = false): { output: Output; evidence: Evidence[] } {
  const schema = aggregate ? OutputSchema.extend({ matters: OutputSchema.shape.matters.max(5000), knowledge: OutputSchema.shape.knowledge.max(5000),
    artifacts: OutputSchema.shape.artifacts.max(3000), questions: OutputSchema.shape.questions.max(5000) }) : OutputSchema
  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw new Error('成果结构无效或试图自行确认业务状态。')
  const output = parsed.data, evidence = new Map<string, Evidence>()
  if (output.investigationResolution && output.investigationResolution.verdict !== 'insufficient' && !output.investigationResolution.citations.length) throw new Error('补证解决判定必须提供依据。')
  const keys = new Set(output.knowledge.map(k => k.key))
  for (const list of [output.knowledge, output.matters, output.artifacts, output.questions])
    if (new Set(list.map(x => x.key)).size !== list.length) throw new Error('同类成果key重复。')
  const failures: string[] = []
  const inspect = (value: unknown, path: string) => {
    if (!value || typeof value !== 'object') return
    if ('sourceId' in value && 'regionId' in value && 'quote' in value) {
      try { const item = citationEvidence(value as Citation, run, path); evidence.set(item.id, item) }
      catch (error) { failures.push((error as Error).message) }
      return
    }
    for (const [key, child] of Object.entries(value)) inspect(child, path + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1'))
  }
  inspect(output, '/output')
  if (failures.length) throw new Error(failures.slice(0, 12).join('\n') + (failures.length > 12 ? '\n另有' + (failures.length - 12) + '处引文错误；修正后重新校验。' : ''))
  for (const item of output.knowledge) {
    if (item.kind === 'conflict' && !item.counterEvidence.length && item.citations.length < 2) throw new Error('冲突须保留双方证据。')
    if (item.relatedKey && !keys.has(item.relatedKey) && !run.knowledge?.some(k => k.key === item.relatedKey)) {
      // Parent keys may be checked by the workflow after restoring the parent revision.
      if (!run.parentRunId) throw new Error('知识关联指向不存在的key。')
    }
  }
  const invalidReferences = (['artifacts', 'questions'] as const).flatMap(group => output[group].flatMap(item => {
    const missing = item.findingKeys.filter(key => !keys.has(key))
    return missing.length ? [{ group, key: item.key, findingKeys: missing }] : []
  }))
  if (invalidReferences.length) throw new Error('成果或追问关联了不存在的知识。' + safeText(JSON.stringify({
    invalidReferences, availableKnowledgeKeys: [...keys],
    correction: 'findingKeys只能引用本次output.knowledge中的key，不能填写事项、图谱节点、材料或未提交的规则标识。只修正对应关联，不要编造知识或重建无关图谱。',
  })))
  return { output, evidence: [...evidence.values()] }
}
