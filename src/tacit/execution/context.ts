/** Bounded evidence neighborhoods. Anchors are retrieval hints, never proof of business identity. */
import { canonicalScope, scopeHint, topicHint } from './understanding.ts'
import { digest } from '../model.ts'
import type { Material, Run, Citation, Scope } from './types.ts'
export interface ContextRegion { sourceId: string; regionId: string; text: string; speaker?: string; businessTime?: string; replyHint?: string;
  excerptStart?: number; excerptEnd?: number; retrievalRole?: 'cited' | 'neighbor' | 'retrieved' }
export interface MatterBundle { id: string; anchor: string; regions: ContextRegion[] }
export function boundedItems<T>(items: T[], maxChars: number): T[] {
  const result: T[] = []; let size = 0
  for (const item of items) { const cost = JSON.stringify(item).length; if (size + cost > maxChars) continue; result.push(item); size += cost }
  return result
}
export function words(text: string): string[] {
  return [...new Set([...new Intl.Segmenter('zh', { granularity: 'word' }).segment(text)]
    .filter(s => s.isWordLike && s.segment.length > 1).map(s => s.segment.toLowerCase()))].slice(0, 40)
}
function anchors(text: string): string[] {
  return [...new Set(text.match(/\b(?:[A-Z]{1,4}-?\d{2,6}[A-Z]?|V\d+(?:\.\d+)*)\b/gi) ?? [])].map(a => a.toUpperCase())
}
export function materialBundles(sources: Material[]): MatterBundle[] {
  const groups = new Map<string, ContextRegion[]>(), seen = new Set<string>()
  for (const source of sources) {
    for (const [index, region] of source.regions.entries()) {
      if (region.messageKey && seen.has(region.messageKey)) continue
      if (region.messageKey) seen.add(region.messageKey)
      if (!region.text.replaceAll('[敏感信息已遮蔽]', '').trim()) continue
      const nearby = source.regions.slice(Math.max(0, index - 1), index + 2)
      const anchor = anchors(region.text)[0] ?? nearby.flatMap(r => anchors(r.text))[0]
      const hints = [...new Set(nearby.map(r => scopeHint(r.text)).filter(h => h !== '||'))]
      const ownHint = scopeHint(region.text)
      const hint = ownHint !== '||' ? ownHint : hints.length === 1 ? hints[0]! : '||'
      const topic = topicHint(region.text)
      // Unanchored passages retain source order; semantic investigation can join them later.
      const key = anchor ? 'anchor:' + anchor.replace(/^([A-Z]+)-(\d+)/, '$1$2') + (hint !== '||' ? ':' + hint : '')
        : topic && hint !== '||' ? 'topic:' + hint + ':' + topic : 'source:' + source.id
      const list = groups.get(key) ?? []
      list.push({ sourceId: source.id, regionId: region.id, text: region.text, speaker: region.speaker,
        businessTime: region.businessTime, replyHint: region.replyHint })
      groups.set(key, list)
    }
  }
  return [...groups].map(([anchor, regions]) => ({ id: 'matter-context-' + digest(anchor).slice(0, 20), anchor: anchor.replace(/^anchor:([A-Z]+)(\d+)(?=:|$)/, 'anchor:$1-$2'), regions }))
}
export function retrieveContext(run: Run, query: string, citations: Citation[], limit = 18): ContextRegion[] {
  const terms = words(query), scored = new Map<string, { value: ContextRegion; score: number }>()
  const add = (source: Material, index: number, score: number) => {
    const r = source.regions[index]
    if (!r || !r.text.replaceAll('[敏感信息已遮蔽]', '').trim()) return
    const key = source.id + '/' + r.id, old = scored.get(key)
    if (!old || score > old.score) scored.set(key, { value: { sourceId: source.id, regionId: r.id, text: r.text.slice(0, 1800),
      speaker: r.speaker, businessTime: r.businessTime, replyHint: r.replyHint }, score })
  }
  for (const source of run.sources) for (const [index, region] of source.regions.entries()) {
    const exact = citations.some(c => c.sourceId === source.id && c.regionId === region.id)
    if (source.historical && !exact) continue
    const score = terms.filter(t => region.text.toLowerCase().includes(t)).length
    if (exact || score >= Math.min(2, terms.length || Infinity)) {
      add(source, index, exact ? 100 : score)
      if (exact) { add(source, index - 1, 90); add(source, index + 1, 90) }
      for (const child of run.sources.filter(s => s.parents.some(p => p.sourceId === source.id && p.locator === region.locator)))
        for (let i = 0; i < Math.min(child.regions.length, 8); i++) add(child, i, 80)
    }
  }
  const result: ContextRegion[] = [], perSource = new Map<string, number>()
  let chars = 0
  for (const { value } of [...scored.values()].sort((a, b) => b.score - a.score)) {
    const cost = JSON.stringify(value).length
    if (chars + cost > 14000 || result.length >= limit || (perSource.get(value.sourceId) ?? 0) >= Math.max(4, Math.ceil(limit / 2))) continue
    result.push(value); chars += cost; perSource.set(value.sourceId, (perSource.get(value.sourceId) ?? 0) + 1)
  }
  return result
}
export function scopeIdentity(scope: Scope): string {
  return digest(Object.fromEntries(Object.entries(canonicalScope(scope)).map(([k, v]) => [k, v.normalize('NFKC').trim().replace(/\s+/g, ' ')])))
}
