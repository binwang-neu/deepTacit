/** Shared deterministic input fingerprint. Derived evidence does not replace the authorized roots. */
import type { Material } from '../execution/types.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { readProjection } from './read-projection.ts'

export function caseMaterials(repository: DomainRepository, caseId: string): Material[] {
  const current = new Map<string, Material>()
  for (const revision of repository.revisions(caseId)) if (revision.kind === 'material') current.set(revision.objectId, revision.value as Material)
  return [...current.values()]
}
export const materialSetSnapshot = (materials: readonly Material[], sourceIds?: readonly string[]) => domainDigest(materials
  .filter(source => !source.derived && !['remote', 'vision'].includes(source.kind) && (!sourceIds || sourceIds.includes(source.id)))
  .map(({ id, hash, regions, supersededBy }) => ({ id, hash, regions, supersededBy })).sort((a, b) => a.id.localeCompare(b.id)))
export const materialSnapshot = (repository: DomainRepository, caseId: string, sourceIds?: readonly string[]) =>
  readProjection(repository, JSON.stringify(['material-snapshot', caseId, sourceIds ? [...new Set(sourceIds)].sort() : null]), () =>
    materialSetSnapshot(caseMaterials(repository, caseId), sourceIds))

/** Membership in a source subtree; authorization and task scope are checked independently. */
export function withinSourceRoots(sourceId: string, roots: readonly string[] | ReadonlySet<string>, parents: (id: string) => readonly string[], seen = new Set<string>()): boolean {
  if (seen.has(sourceId)) return false
  if ('has' in roots ? roots.has(sourceId) : roots.includes(sourceId)) return true
  seen.add(sourceId)
  return parents(sourceId).some(parent => withinSourceRoots(parent, roots, parents, seen))
}
export function materialPages(source: Material) {
  return source.regions.flatMap(region => Array.from({ length: Math.max(1, Math.ceil(region.text.length / 8000)) }, (_, index) => ({
    regionId: region.id, offset: index * 8000, locator: region.text.length <= 8000 ? region.locator : region.locator + ':' + index * 8000,
    hash: domainDigest(region.text.slice(index * 8000, (index + 1) * 8000)),
  })))
}
