/** Corpus-bound verification retrieval with explicit quote windows and reserved counterevidence capacity. */
import { digest } from '../model.ts'
import { words, type ContextRegion } from './context.ts'
import type { Citation, Run } from './types.ts'

export const VERIFICATION_VERSION = 'evidence-review-2'
const riskPattern = /更正|撤销|不再|作废|取消|不需要|无需|未通过|不能|无法|例外|仍然|不适用|有误|失效|驳回|未实现|不成立/
const codes = (text: string) => [...new Set((text.match(/\b[A-Z]{1,4}[-_ ]?\d{2,6}[A-Z]?\b/gi) ?? []).map(v => v.toUpperCase().replace(/[-_ ]/g, '')))]
export interface VerificationClaim { text: string; citations: Citation[]; counterEvidence?: Citation[] }
export interface VerificationCoverage {
  candidateRegions: number; selectedRegions: number; omittedCandidates: number;
  omittedRiskRegions: number; missingCitations: number; bounded: true
}
export function verificationIndex(run: Run) {
  const entries = run.sources.flatMap(source => source.regions.filter(region => region.text.replaceAll('[敏感信息已遮蔽]', '').trim())
    .map(region => ({ source, region, lower: region.text.toLowerCase(), codes: codes(region.text), risk: riskPattern.test(region.text) })))
  // All corpus changes invalidate verification, even when the retrieval top-N is unchanged.
  // Acquisition timestamps and source ordering are irrelevant; activity/coverage/lineage are not.
  const corpusDigest = digest(run.sources.map(s => [s.id, s.hash, Boolean(s.historical), s.supersededBy?.slice().sort() ?? [], s.coverage,
    s.parents.map(p => [p.sourceId, p.locator]).sort(), s.regions.map(r => [r.id, r.locator, digest(r.text), r.messageKey, r.speaker, r.businessTime, r.method]).sort()]).sort())
  return { entries, corpusDigest, sources: new Map(run.sources.map(s => [s.id, s])) }
}
export type VerificationIndex = ReturnType<typeof verificationIndex>
/** A bounded excerpt must actually contain the cited quote, including quotes late in a long region. */
function excerpt(text: string, needle: string, maxChars = 2200) {
  const at = needle ? text.indexOf(needle) : -1
  const start = at < 0 ? 0 : Math.max(0, at - Math.floor(Math.max(0, maxChars - needle.length) / 2))
  return { text: text.slice(start, start + maxChars), excerptStart: start, excerptEnd: Math.min(text.length, start + maxChars) }
}
export function verificationContext(run: Run, claim: VerificationClaim, index = verificationIndex(run)) {
  const terms = words(claim.text), anchors = codes(claim.text + ' ' + claim.citations.map(c => c.quote).join(' ')), counter = claim.counterEvidence ?? []
  const neighbors = new Set<string>()
  const addNeighbors = (sourceId: string, locator: string) => {
    const source = index.sources.get(sourceId)
    let at = source?.regions.findIndex(r => r.id === locator || r.locator === locator) ?? -1
    if (at < 0 && /^P\d+$/.test(locator)) {
      at = source?.regions.findIndex(r => /^P\d+$/.test(r.id) && Number(r.id.slice(1)) > Number(locator.slice(1))) ?? -1
      if (at < 0 && source?.regions.length) at = source.regions.length - 1
    }
    if (at >= 0) for (const r of source!.regions.slice(Math.max(0, at - 1), at + 2)) neighbors.add(sourceId + '/' + r.id)
  }
  for (const cite of claim.citations) {
    addNeighbors(cite.sourceId, cite.regionId)
    for (const parent of index.sources.get(cite.sourceId)?.parents ?? []) addNeighbors(parent.sourceId, parent.locator)
  }
  const candidates = index.entries.flatMap(({ source, region, lower, codes: regionCodes, risk: regionRisk }) => {
    const citations = claim.citations.filter(c => c.sourceId === source.id && c.regionId === region.id)
    if (source.historical && !citations.length) return []
    const neighbor = neighbors.has(source.id + '/' + region.id)
    const score = terms.filter(t => lower.includes(t)).length
    const sameCode = regionCodes.some(code => anchors.includes(code))
    if (!citations.length && !neighbor && !sameCode && score < Math.min(2, terms.length || Infinity)) return []
    const quotedCounter = counter.some(c => c.sourceId === source.id && c.regionId === region.id)
    const risk = quotedCounter || regionRisk
    return [{ source, region, citations, risk, score, quotedCounter, sameCode, neighbor }]
  }).sort((a, b) => Number(b.quotedCounter) - Number(a.quotedCounter) || Number(Boolean(b.citations.length)) - Number(Boolean(a.citations.length))
    || Number(b.risk) - Number(a.risk) || Number(b.neighbor) - Number(a.neighbor) || Number(b.sameCode) - Number(a.sameCode) || b.score - a.score
    || a.source.id.localeCompare(b.source.id) || a.region.id.localeCompare(b.region.id))
  // Reserve early slots for newly retrieved risk material, so many support quotations cannot crowd it out.
  const reserved = candidates.filter(c => c.risk && !c.citations.length).slice(0, 4)
  const order = [...candidates.filter(c => c.quotedCounter), ...reserved, ...candidates]
  const visited = new Set<string>(), regions: ContextRegion[] = [], selected = new Set<string>()
  let chars = 0
  for (const item of order) {
    const itemKey = item.source.id + '/' + item.region.id
    if (visited.has(itemKey)) continue
    visited.add(itemKey)
    // Multiple quotes in a long region can require several windows. Never claim an omitted quote was read.
    const needles = item.citations.length ? item.citations.map(c => c.quote) : [
      item.risk ? item.region.text.match(riskPattern)?.[0] ?? '' : terms.find(t => item.region.text.toLowerCase().includes(t)) ?? ''
    ]
    for (const needle of needles) {
      if (regions.some(r => r.sourceId === item.source.id && r.regionId === item.region.id && (!needle || r.text.includes(needle)))) continue
      const value: ContextRegion = { sourceId: item.source.id, regionId: item.region.id, ...excerpt(item.region.text, needle), speaker: item.region.speaker,
        businessTime: item.region.businessTime, replyHint: item.region.replyHint,
        retrievalRole: item.citations.length ? 'cited' : item.neighbor ? 'neighbor' : 'retrieved' }
      const cost = JSON.stringify(value).length
      if (regions.length >= 12 || chars + cost > 14000) continue
      regions.push(value); chars += cost; selected.add(item.source.id + '/' + item.region.id)
    }
  }
  const omitted = candidates.filter(c => !selected.has(c.source.id + '/' + c.region.id))
  const coverage: VerificationCoverage = { candidateRegions: candidates.length, selectedRegions: selected.size,
    omittedCandidates: omitted.length, omittedRiskRegions: candidates.filter(c => c.risk && (!selected.has(c.source.id + '/' + c.region.id)
      || [...c.region.text.matchAll(new RegExp(riskPattern.source, 'g'))].some(m => !regions.some(r => r.sourceId === c.source.id && r.regionId === c.region.id
        && r.excerptStart! <= m.index && r.excerptEnd! >= m.index + m[0].length)))).length,
    missingCitations: claim.citations.filter(c => !regions.some(r => r.sourceId === c.sourceId && r.regionId === c.regionId && r.text.includes(c.quote))).length, bounded: true }
  return { regions, coverage, contextDigest: digest([VERIFICATION_VERSION, run.contextFingerprint, index.corpusDigest, claim, regions, coverage]) }
}
