/** Local evidence search and source lineage; never invokes a model or remote service. */
import { z } from 'zod'
import { safeRegions, safeText } from '../data-policy.ts'
import { words } from './context.ts'
import type { Run, Material, Region } from './types.ts'
export const EvidenceQuerySchema = z.object({
  q: z.string().max(300).default(''), kind: z.enum(['all', 'docx', 'image', 'remote', 'pdf', 'xlsx', 'text']).default('all'),
  coverage: z.enum(['all', 'complete', 'partial', 'unreadable', 'permission_required', 'unsupported']).default('all'),
  history: z.enum(['current', 'all']).default('current'), offset: z.coerce.number().int().min(0).max(1000000).default(0),
  material: z.string().max(160).default(''), browse: z.enum(['0', '1']).default('0')
}).strict()
export type EvidenceQuery = z.infer<typeof EvidenceQuerySchema>
const images = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tiff', 'tif'])
export function materialKind(source: Material): string {
  return images.has(source.kind) ? 'image' : ['txt', 'md', 'json', 'csv', 'log'].includes(source.kind) ? 'text' : source.kind
}
function canonicalAnchor(text: string): string { return text.normalize('NFKC').toLowerCase().replace(/[\s_-]/g, '') }
/** Image-only Word paragraphs have no text region in older snapshots; locate their neighbors. */
export function locationContext(source: Material, locator: string): Region[] {
  const regions = safeRegions(source.regions), exact = regions.findIndex(r => r.id === locator || r.locator === locator)
  if (exact >= 0) return regions.slice(Math.max(0, exact - 1), exact + 2).map(r => ({ ...r, text: r.text.slice(0, 800) }))
  if (!/^P\d+$/.test(locator)) return []
  const number = Number(locator.slice(1)), next = regions.findIndex(r => /^P\d+$/.test(r.locator) && Number(r.locator.slice(1)) > number)
  const index = next < 0 ? regions.length : next
  return regions.slice(Math.max(0, index - 1), index + 1).map(r => ({ ...r, text: r.text.slice(0, 800) }))
}
/** Exact recorded parent edges, with bounded traversal; shared images may have several origins. */
export function sourceOrigins(run: Run, sourceId: string) {
  const byId = new Map(run.sources.map(s => [s.id, s])), seen = new Set<string>([sourceId]), pending = [{ id: sourceId, depth: 0 }]
  const origins: { sourceId: string; title: string; locator: string; depth: number; historical: boolean; region?: Region; context: Region[] }[] = []
  const edges = new Set<string>()
  for (let index = 0; index < pending.length && origins.length < 64; index++) {
    const current = pending[index]!
    if (current.depth >= 8) continue
    for (const parent of byId.get(current.id)?.parents ?? []) {
      if (origins.length >= 64) break
      const source = byId.get(parent.sourceId), key = parent.sourceId + '\0' + parent.locator
      if (!source || parent.sourceId === sourceId || edges.has(key)) continue
      edges.add(key)
      const region = safeRegions(source.regions).find(r => r.locator === parent.locator || r.id === parent.locator)
      origins.push({ sourceId: source.id, title: safeText(source.title), locator: parent.locator, depth: current.depth + 1,
        historical: Boolean(source.historical), region: region ? { ...region, text: region.text.slice(0, 800) } : undefined,
        context: locationContext(source, parent.locator) })
      if (!seen.has(source.id)) { seen.add(source.id); pending.push({ id: source.id, depth: current.depth + 1 }) }
    }
  }
  return origins
}
export function sourceLabel(run: Run, source: Material): string {
  const first = source.parents[0], parent = first && run.sources.find(s => s.id === first.sourceId)
  return safeText(source.title) + (parent ? ' ← ' + safeText(parent.title) + ' · ' + first.locator : '')
    + ' [' + source.hash.slice(0, 8) + ']'
}
export function searchEvidence(run: Run, raw: Partial<EvidenceQuery>) {
  const query = EvidenceQuerySchema.parse(raw), text = query.q.normalize('NFKC').trim().toLowerCase(), terms = words(text)
  const identifier = /^[a-z]{1,4}[\s_-]*\d{2,6}[a-z]?$/i.test(text) ? canonicalAnchor(text) : ''
  const sources = run.sources.filter(s => (query.history === 'all' || !s.historical)
    && (query.kind === 'all' || materialKind(s) === query.kind) && (query.coverage === 'all' || s.coverage === query.coverage)
    && (!query.material || query.material === s.id))
  const hits: { sourceId: string; title: string; kind: string; coverage: string; historical: boolean; region: Region; score: number; context: Region[]; round: number; sourceIndex: number; regionIndex: number }[] = []
  for (const [sourceIndex, source] of sources.entries()) {
    if (!text) continue
    const regions = safeRegions(source.regions)
    const rounds = new Map<number, number>()
    for (const [index, region] of regions.entries()) {
      const body = region.text.normalize('NFKC').toLowerCase(), phrase = text && body.includes(text)
      const codes = [...body.matchAll(/\b[a-z]{1,4}[\s_-]*\d{2,6}[a-z]?\b/gi)]
      const code = identifier && codes.find(c => canonicalAnchor(c[0]) === identifier)
      const score = !text ? 1 : identifier ? code ? 100 : 0 : phrase ? 100 : terms.length && terms.every(t => body.includes(t)) ? terms.length : 0
      if (!score || region.text.includes('敏感信息已遮蔽')) continue
      const at = code ? code.index : Math.max(0, body.indexOf(text || terms[0] || ''))
      const excerpt = region.text.slice(Math.max(0, at - 400), Math.max(0, at - 400) + 1600)
      const round = rounds.get(score) ?? 0; rounds.set(score, round + 1)
      hits.push({ sourceId: source.id, title: safeText(source.title), kind: materialKind(source), coverage: source.coverage,
        historical: Boolean(source.historical), region: { ...region, text: excerpt }, score,
        round, sourceIndex, regionIndex: index,
        context: regions.slice(Math.max(0, index - 1), index + 2).map(r => ({ ...r, text: r.text.slice(0, 800) })) })
    }
  }
  // Within the same relevance tier, show one result per source before its next result.
  // Preserve source/region order rather than sorting paragraph IDs lexically (P10 before P2).
  hits.sort((a, b) => b.score - a.score || a.round - b.round || a.sourceIndex - b.sourceIndex || a.regionIndex - b.regionIndex)
  const limit = 20, total = text ? hits.length : sources.length
  return { query, mode: text ? 'regions' as const : 'sources' as const, total, sourceCount: sources.length, limit, offset: query.offset,
    materials: text ? [] : sources.slice(query.offset, query.offset + limit).map(s => ({ sourceId: s.id, title: safeText(s.title), label: sourceLabel(run, s),
      kind: materialKind(s), coverage: s.coverage, historical: Boolean(s.historical), regionCount: s.regions.length })),
    hits: hits.slice(query.offset, query.offset + limit).map(({ round, sourceIndex, regionIndex, ...hit }) => ({ ...hit, origins: sourceOrigins(run, hit.sourceId) })),
    nextOffset: query.offset + limit < total ? query.offset + limit : undefined, previousOffset: query.offset ? Math.max(0, query.offset - limit) : undefined }
}
/** Recompute derived-source activity so retained old snapshots cannot hide current OCR coverage gaps. */
export function refreshMaterialActivity(run: Run): void {
  const byId = new Map(run.sources.map(s => [s.id, s]))
  const active = new Set(run.sources.filter(s => !s.parents.length && !s.historical && !s.supersededBy?.length).map(s => s.id))
  let size = -1
  while (size !== active.size) {
    size = active.size
    for (const source of run.sources) if (!source.supersededBy?.length && source.parents.some(p => active.has(p.sourceId)
      && (source.kind !== 'remote' || byId.get(p.sourceId)?.links.some(l => source.paths.includes(l.url) && l.locator === p.locator)))) active.add(source.id)
  }
  for (const source of run.sources) source.historical = !active.has(source.id)
}
export function collectionReadiness(run: Run) {
  const active = run.sources.filter(s => !s.historical), urls = new Set(active.flatMap(s => s.links.map(l => l.url)))
  const attempts = [...urls].map(url => ({ url, read: run.reads.findLast(r => r.url === url) }))
  return { originals: active.filter(s => !s.parents.length).length, readableRegions: active.reduce((n, s) => n + s.regions.filter(r => r.text.trim() && !r.text.includes('敏感信息已遮蔽')).length, 0),
    images: active.filter(s => materialKind(s) === 'image').length,
    unreadable: active.filter(s => ['unreadable', 'unsupported', 'permission_required'].includes(s.coverage)).length,
    missingAttachments: active.reduce((n, s) => n + s.attachments.filter(a => !a.materialId).length, 0),
    links: urls.size, linksUnattempted: attempts.filter(a => !a.read).length,
    linksIncomplete: attempts.filter(a => a.read && a.read.coverage !== 'complete').length,
    reusedLinks: run.reads.filter(r => r.url && r.reusedFromRunId).length, newLinkReads: run.reads.filter(r => r.url && !r.reusedFromRunId).length,
    hasAnalysis: Boolean(run.output), modelCalls: run.calls.length }
}
