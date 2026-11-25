import { expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { Store } from '../src/app/store.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { caseImpact } from '../src/tacit/domain/impact.ts'
import { caseOutcomes } from '../src/tacit/domain/outcomes.ts'
import { readProjection, withReadProjection } from '../src/tacit/domain/read-projection.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tacit-read-projection-'))
  const store = new Store(join(root, 'orchestrator.sqlite'))
  const repo = new DomainRepository(store, { enqueue() {} } as never)
  const write = (caseId: string, title: string) => repo.write({ key: title, caseId, objectId: caseId, kind: 'case',
    expectedRevision: repo.latest(caseId, caseId)?.revision ?? 0, inputSnapshot: 'test', origin: 'user', actor: 'human', value: { title } })
  return { root, store, repo, write, close() { store.close(); rmSync(root, { recursive: true, force: true }) } }
}

test('derived reads reuse work inside one synchronous request, never across requests or cases', () => {
  const f = fixture()
  try {
    f.write('a', 'A'); f.write('b', 'B')
    const calculate = vi.fn(() => ({ result: true }))
    withReadProjection(f.repo, () => {
      const first = readProjection(f.repo, 'test', calculate)
      expect(withReadProjection(f.repo, () => readProjection(f.repo, 'test', calculate))).toBe(first)
      const impact = caseImpact(f.repo, 'a'), outcomes = caseOutcomes(f.repo, 'a')
      expect(caseImpact(f.repo, 'a')).toBe(impact)
      expect(caseOutcomes(f.repo, 'a')).toBe(outcomes)
      expect(caseImpact(f.repo, 'b')).not.toBe(impact)
      const a = f.repo.revisions('a')
      a.pop()
      expect(f.repo.revisions('a')).toHaveLength(1)
      expect(f.repo.revisions('b')[0]!.caseId).toBe('b')
    })
    expect(calculate).toHaveBeenCalledTimes(1)
    withReadProjection(f.repo, () => readProjection(f.repo, 'test', calculate))
    readProjection(f.repo, 'test', calculate)
    expect(calculate).toHaveBeenCalledTimes(3)
    const before = f.repo.revisions('a')
    f.write('a', 'A updated')
    expect(withReadProjection(f.repo, () => f.repo.revisions('a'))).toHaveLength(before.length + 1)
    expect(() => withReadProjection(f.repo, () => { readProjection(f.repo, 'test', calculate); throw Error('render failed') })).toThrow('render failed')
    withReadProjection(f.repo, () => readProjection(f.repo, 'test', calculate))
    expect(calculate).toHaveBeenCalledTimes(5)
  } finally { f.close() }
})

test('same connection writes, rollbacks and external commits invalidate scoped reads', () => {
  const f = fixture(), external = new DatabaseSync(f.store.path)
  try {
    f.write('a', 'A')
    withReadProjection(f.repo, () => {
      expect(f.repo.revisions('a')).toHaveLength(1)
      const before = caseImpact(f.repo, 'a')
      f.write('a', 'A updated')
      expect(f.repo.revisions('a')).toHaveLength(2)
      expect(caseImpact(f.repo, 'a')).not.toBe(before)
      const read = () => f.store.db.prepare("SELECT value FROM tacit_domain_meta WHERE key='projection-test'").get()?.value
      expect(readProjection(f.repo, 'meta', read)).toBeUndefined()
      external.prepare("INSERT INTO tacit_domain_meta VALUES('projection-test','external')").run()
      expect(readProjection(f.repo, 'meta', read)).toBe('external')
      expect(() => f.store.atomic(() => {
        f.store.db.prepare("UPDATE tacit_domain_meta SET value='temporary' WHERE key='projection-test'").run()
        expect(readProjection(f.repo, 'meta', read)).toBe('temporary')
        throw Error('rollback')
      })).toThrow('rollback')
      // A scope is read-only in production, but must not leak an abandoned transaction value.
      expect(readProjection(f.repo, 'meta', read)).toBe('external')
    })
  } finally { external.close(); f.close() }
})

test('material fingerprints are reused per source set without changing digests or retaining stale writes', async () => {
  const { materialSnapshot, materialSetSnapshot } = await import('../src/tacit/domain/materials.ts')
  const f = fixture()
  try {
    const material = { id: 'source', hash: 'original', kind: 'txt', regions: [{ id: 'r', text: '原始业务材料', locator: 'line:1' }], parents: [] }
    f.repo.write({ key: 'material', caseId: 'a', objectId: 'source', kind: 'material', expectedRevision: 0, inputSnapshot: 'test', origin: 'user', actor: 'human', value: material })
    const reads = vi.spyOn(f.repo, 'revisions')
    withReadProjection(f.repo, () => {
      const first = materialSnapshot(f.repo, 'a', ['source', 'other'])
      expect(first).toBe(materialSetSnapshot([material] as never, ['source', 'other']))
      expect(materialSnapshot(f.repo, 'a', ['other', 'source', 'source'])).toBe(first)
      expect(reads).toHaveBeenCalledTimes(1)
      expect(materialSnapshot(f.repo, 'a', [])).not.toBe(first)
      f.repo.write({ key: 'changed', caseId: 'a', objectId: 'source', kind: 'material', expectedRevision: 1, inputSnapshot: 'test', origin: 'user', actor: 'human', value: { ...material, hash: 'changed' } })
      expect(materialSnapshot(f.repo, 'a', ['source', 'other'])).not.toBe(first)
    })
  } finally { f.close() }
})
