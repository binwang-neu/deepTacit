/** Paged navigation over an already-authorized source set; no evidence reads or persistence side effects. */
import type { Material } from '../execution/types.ts'
export interface MaterialIndexPage {
  sourceId?: string; offset?: number; limit?: number; regionOffset?: number; regionLimit?: number
}
export function materialIndexPage(materials: readonly Material[], needsRevalidation: (id: string) => boolean, page: MaterialIndexPage = {}) {
  const { sourceId, offset = 0, limit = 20, regionOffset = 0, regionLimit = 20 } = page
  if (![offset, regionOffset].every(value => Number.isSafeInteger(value) && value >= 0)
    || ![limit, regionLimit].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 50)) throw new Error('Invalid material navigation page')
  const selected = sourceId ? materials.filter(source => source.id === sourceId) : materials
  if (sourceId && !selected.length) throw new Error('Unknown authorized source')
  return { total: selected.length, offset, limit, nextOffset: offset + limit < selected.length ? offset + limit : null,
    navigationOnly: true, warning: 'This page is not evidence that omitted materials or regions were read. Continue paging and use tacit_read before citing.',
    materials: selected.slice(offset, offset + limit).map(({ id, title, kind, coverage, warnings, links, images, attachments, regions, historical, supersededBy }) =>
      ({ id, title, kind, coverage, warnings, links, images, attachments, historical, supersededBy, needsRevalidation: needsRevalidation(id),
        regionCount: regions.length, regionOffset, nextRegionOffset: regionOffset + regionLimit < regions.length ? regionOffset + regionLimit : null,
        regions: regions.slice(regionOffset, regionOffset + regionLimit).map(region => ({ id: region.id, locator: region.locator, chars: region.text.length })) })) }
}
