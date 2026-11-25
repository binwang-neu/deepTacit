/** Duplicate-content and recorded-origin counts are review aids, never independent-witness counts. */
import { digest } from '../model.ts'
import type { Citation, Material } from './types.ts'

export function evidenceDiversity(citations: Citation[], sources: Material[]) {
  const byId = new Map(sources.map(s => [s.id, s]))
  const members = citations.flatMap((citation, index) => {
    const source = byId.get(citation.sourceId), region = source?.regions.find(r => r.id === citation.regionId)
    if (!source || !region || !citation.quote.trim() || !region.text.includes(citation.quote)) return []
    const text = region.text.normalize('NFKC').trim().replace(/\s+/g, ' ')
    // A known message copied to several exports is one recorded message. Otherwise the
    // snapshot is the conservative origin unit; several OCR/vision boxes are not witnesses.
    const originId = 'origin-' + digest(region.messageKey ? ['message', region.messageKey, text] : ['snapshot', source.hash])
    return [{ index, sourceId: source.id, regionId: region.id, originId, textFamilyId: 'text-family-' + digest(text),
      historical: Boolean(source.historical), visualCandidate: region.method === 'vision_model' }]
  })
  const groups = new Map<string, typeof members>()
  for (const member of members) { const group = groups.get(member.textFamilyId) ?? []; group.push(member); groups.set(member.textFamilyId, group) }
  return { citationCount: citations.length, locatedCount: members.length,
    sourceCount: new Set(members.map(m => m.sourceId)).size, recordedOriginCount: new Set(members.map(m => m.originId)).size,
    distinctTextCount: groups.size,
    repeatedTextGroups: [...groups].filter(([, group]) => group.length > 1).map(([familyId, group]) => ({ familyId, citationIndexes: group.map(m => m.index) })),
    members, independence: 'not_established' as const,
    note: '同一消息、快照或相同正文不计为多份独立佐证；相同文字也不能证明转发关系或否定不同人员的独立发言。' }
}
