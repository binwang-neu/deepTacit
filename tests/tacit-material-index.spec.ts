import { test, expect } from 'vitest'
import { materialIndexPage } from '../src/tacit/domain/material-index.ts'
import type { Material } from '../src/tacit/execution/types.ts'
const sources = (): Material[] => Array.from({ length: 55 }, (_, i) => ({ id: 'source-' + i, title: 'Synthetic source ' + i, kind: 'text', hash: 'synthetic-hash',
  coverage: 'partial', paths: [], blob: 'unused-synthetic-blob', importedAt: '2026-01-01T00:00:00Z', parents: [], warnings: ['not completely covered'], links: [], images: [], attachments: [],
  regions: Array.from({ length: 65 }, (_, n) => ({ id: 'region-' + n, locator: 'line:' + n, text: 'synthetic original content' })) }))
test('large source and region lists page deterministically with explicit gaps', () => {
  const original = sources()
  original[0]!.attachments = [{ name: '原报告.docx', locator: 'line:2' }]
  const before = JSON.stringify(original), first = materialIndexPage(original, id => id === 'source-1')
  expect(first.materials).toHaveLength(20)
  expect(first).toMatchObject({ total: 55, nextOffset: 20, navigationOnly: true })
  expect(first.materials[0]).toMatchObject({ regionCount: 65, nextRegionOffset: 20, coverage: 'partial', warnings: ['not completely covered'] })
  expect(first.materials[0]!.regions).toHaveLength(20)
  expect(first.materials[0]!.attachments).toEqual([{ name: '原报告.docx', locator: 'line:2' }])
  expect(first.materials[1]!.needsRevalidation).toBe(true)
  expect(first.warning).toContain('not evidence')
  const second = materialIndexPage(original, () => false, { offset: 20 })
  const last = materialIndexPage(original, () => false, { offset: 40 })
  expect(new Set([...first.materials, ...second.materials, ...last.materials].map(source => source.id)).size).toBe(55)
  expect(last.nextOffset).toBeNull()
  const regionPage = materialIndexPage(original, () => false, { sourceId: 'source-0', regionOffset: 60 })
  expect(regionPage.materials).toHaveLength(1)
  expect(regionPage.materials[0]!.regions.map(region => region.id)).toEqual(['region-60', 'region-61', 'region-62', 'region-63', 'region-64'])
  expect(regionPage.materials[0]!.nextRegionOffset).toBeNull()
  expect(JSON.stringify(original)).toBe(before)
})
test('the paging helper cannot expand an already-authorized source subset', () => {
  const subset = sources().slice(0, 2)
  expect(() => materialIndexPage(subset, () => false, { sourceId: 'source-2' })).toThrow('Unknown authorized source')
  expect(materialIndexPage(subset, () => false, { offset: 10 }).materials).toEqual([])
})
test('page controls are integer-bounded even for direct internal callers', () => {
  for (const page of [{ limit: 0 }, { limit: 51 }, { regionLimit: 51 }, { regionOffset: -1 }, { offset: 0.5 }])
    expect(() => materialIndexPage(sources(), () => false, page)).toThrow('Invalid material navigation page')
})
