/** Value-ranked follow-up plans and explicit candidate resolution, independent of task execution status. */
import { digest } from '../model.ts'
import { normalize } from './understanding.ts'
import type { Output, Run } from './types.ts'
export function rankedRequests(outputs: Output[], run: Run) {
  const requests = outputs.flatMap(o => o.investigationRequests ?? []).map(request => {
    const query = normalize(request.query).toLowerCase()
    // A shared topic is a retrieval hint, never proof that two questions are equivalent.
    const id = 'investigation-' + digest([query, normalize(request.purpose), request.expectedResolution ?? '', request.url ?? '', request.citations.map(c => [c.sourceId, c.regionId]).sort()])
    const linkedFindings = outputs.flatMap(o => o.knowledge).filter(k => request.findingKeys?.includes(k.key)
      || k.citations.some(c => request.citations.some(v => v.sourceId === c.sourceId && v.regionId === c.regionId)))
    const uncertainty = linkedFindings.some(k => k.kind === 'conflict' || k.counterEvidence.length > 0)
    const available = request.citations.some(c => run.sources.some(s => s.id === c.sourceId && s.regions.length))
    const priority = (request.impact === 'critical' ? 100 : request.impact === 'low' ? 10 : 40) + (uncertainty ? 30 : 0) + (available ? 10 : 0) - (request.url ? 5 : 0)
    return { ...request, id, priority, expectedResolution: request.expectedResolution || '检查新增证据能否支持或反驳该疑问；不足时保留未解决状态。' }
  })
  const unique = new Map<string, typeof requests[number]>()
  for (const request of requests.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))) if (!unique.has(request.id)) unique.set(request.id, request)
  return [...unique.values()]
}
export function taskResolution(output: Output) {
  const resolution = output.investigationResolution
  return resolution ? { resolution: resolution.verdict, resolutionReason: resolution.reason }
    : { resolution: 'not_assessed' as const, resolutionReason: '已完成补读，但没有给出有据的疑问解决判定。' }
}
export function rankLinks(links: { url: string; sourceId: string; locator: string }[], run: Run) {
  const terms = [...new Set((run.objective + ' ' + run.scope).match(/[\u4e00-\u9fff]{2,}|[a-z\d-]+/gi) ?? [])]
  return links.map((link, index) => {
    const source = run.sources.find(s => s.id === link.sourceId)
    const text = source?.regions.find(r => r.id === link.locator || r.locator === link.locator)?.text ?? ''
    return { link, index, score: terms.filter(t => text.includes(t)).length * 3 + (/问题|流程|报告|生产|SOP|确认图/.test(text) ? 2 : 0) }
  }).sort((a, b) => b.score - a.score || a.index - b.index).map(v => v.link)
}
