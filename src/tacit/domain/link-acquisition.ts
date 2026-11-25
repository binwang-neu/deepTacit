/** One authenticated acquisition path for a worker or an operator, with the same attempt ledger and quotas. */
import type { Runtime } from '../../app/runtime.ts'
import { join } from 'node:path'
import { readFileSync, mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { bytesHash } from '../ingest/index.ts'
import { readLink, remoteMaterial } from '../execution/links.ts'
import { publicDocumentUrl } from '../execution/public-article.ts'
import type { Material } from '../execution/types.ts'
import { serverLinkOptions, linkRetry, type LinkAccess } from './link-access.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { invalidateDependents } from './impact.ts'
import { BudgetLedger } from './budget.ts'
import { caseMaterials } from './materials.ts'

export async function acquireRecordedLink(runtime: Runtime, repository: DomainRepository, sourceId: string, url: string, signal: AbortSignal,
  actor: string, origin: 'user' | 'agent', context: () => { caseId: string; mandateId: string; sourceIds?: string[] }) {
  const { caseId, mandateId, sourceIds } = context()
  const sources = caseMaterials(repository, caseId).filter(item => repository.sourceAllowed(mandateId, item.id, new Set(), sourceIds))
  const source = sources.find(item => item.id === sourceId && !item.supersededBy?.length)
  const link = source?.links.find(link => link.url === url)
  if (!source || !link) throw new Error('Link must occur in an authorized source')
  const cacheId = domainDigest([caseId, sourceId, source.hash, url])
  const cached = runtime.store.db.prepare('SELECT value FROM tacit_link_access WHERE id=?').get(cacheId)
  const isPublicDocument = publicDocumentUrl(new URL(url))
  const configuration = serverLinkOptions(runtime.machine.stateDir, process.env, '.env', isPublicDocument ? 'network-only' : 'full')
  if (isPublicDocument) configuration.generation = domainDigest(['public-document-v1', configuration.generation])
  const ownAccess = cached ? JSON.parse(String(cached.value)) as LinkAccess : undefined
  // Reuse only exact URLs under current authorized source revisions in this case.
  // An unrelated/foreign source's cache never grants access or reveals its result.
  const authorizedSources = new Map(sources.map(item => [item.id, item]))
  const related = runtime.store.db.prepare("SELECT id,value FROM tacit_link_access WHERE case_id=? AND json_extract(value,'$.url')=?")
    .all(caseId, url).flatMap(row => {
      const access = JSON.parse(String(row.value)) as LinkAccess, parent = authorizedSources.get(access.sourceId)
      return parent && row.id === domainDigest([caseId, parent.id, parent.hash, url]) ? [access] : []
    }).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
  const previousAccess = ownAccess?.state === 'unknown' ? ownAccess : related.find(access => access.state === 'unknown') ?? related[0] ?? ownAccess
  const retry = linkRetry(previousAccess, configuration.generation)
  if (!retry.attempt) {
    const reused = { ...previousAccess, sourceId, reused: true, retryReason: retry.reason }
    if (previousAccess?.state !== 'unknown' && previousAccess?.sourceId !== sourceId) runtime.store.atomic(() => {
      context()
      const materialRevision = previousAccess?.materialId && repository.latest(caseId, previousAccess.materialId)
      if (materialRevision) {
        const material = materialRevision.value as Material
        const parents = [...new Map([...material.parents, { sourceId, locator: link.locator }].map(parent => [domainDigest(parent), parent])).values()]
        repository.write({ key: 'link-alias-' + domainDigest([cacheId, materialRevision.id, parents]), caseId,
          objectId: material.id, kind: 'material', expectedRevision: materialRevision.revision, inputSnapshot: material.hash,
          actor, origin, value: { ...material, parents } })
      }
      runtime.store.db.prepare('INSERT INTO tacit_link_access VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(cacheId, caseId, JSON.stringify(reused))
    })
    return reused
  }
  const attemptNumber = (previousAccess?.attemptNumber ?? (previousAccess ? 1 : 0)) + 1
  const attemptId = domainDigest([cacheId, attemptNumber, configuration.generation])
  // Reserve before network I/O. Incomplete/unknown reads count toward the link budget too.
  runtime.store.atomic(() => {
    const currentAccess = runtime.store.db.prepare('SELECT value FROM tacit_link_access WHERE id=?').get(cacheId)
    if (String(currentAccess?.value ?? '') !== String(cached?.value ?? '')) throw new Error('Link acquisition changed; read the recorded attempt instead of duplicating it')
    const budget = new BudgetLedger(runtime.store).get(repository.mandate(mandateId)!.budgetId)
    if (!budget) throw new Error('No case budget')
    const count = Number(runtime.store.db.prepare("SELECT COUNT(*) n FROM tacit_link_attempt WHERE case_id=? AND json_extract(value,'$.attemptId') IS NOT NULL").get(caseId)!.n)
      + Number(runtime.store.db.prepare("SELECT COUNT(*) n FROM tacit_link_access WHERE case_id=? AND json_extract(value,'$.attemptId') IS NULL").get(caseId)!.n)
    if (count >= (budget.maxLinks ?? 30))
      throw new Error('Case link budget exhausted')
    const depth = (material: Material, seen = new Set<string>()): number => {
      if (material.kind !== 'remote') return 0
      if (seen.has(material.id)) return Infinity
      const visited = new Set([...seen, material.id])
      return 1 + Math.min(...material.parents.map(parent => {
        const original = sources.find(item => item.id === parent.sourceId)
        return original ? depth(original, visited) : Infinity
      }))
    }
    if (depth(source) + 1 > (budget.maxDepth ?? 1)) throw new Error('Link depth budget exhausted')
    if (previousAccess) runtime.store.db.prepare('INSERT OR IGNORE INTO tacit_link_attempt VALUES(?,?,?)').run(
      domainDigest([cacheId, 'prior', previousAccess]), caseId, JSON.stringify({ previous: previousAccess, at: new Date().toISOString() }))
    const reserved = { sourceId, url, state: 'unknown', attemptId, attemptNumber, generation: configuration.generation,
      at: new Date().toISOString(), reason: 'Link read reserved; no durable result yet' }
    runtime.store.db.prepare('INSERT INTO tacit_link_access VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(cacheId, caseId, JSON.stringify(reserved))
    runtime.store.db.prepare('INSERT INTO tacit_link_attempt VALUES(?,?,?)').run(attemptId, caseId, JSON.stringify(reserved))
  })
  const blobs = join(runtime.machine.stateDir, 'blobs'); mkdirSync(blobs, { recursive: true, mode: 0o700 })
  const result = await readLink(url, configuration.options, signal)
  const material = remoteMaterial(url, result, blobs, { sourceId, locator: link.locator })
  return runtime.store.atomic(() => {
    context()
    const current = runtime.store.db.prepare('SELECT value FROM tacit_link_access WHERE id=?').get(cacheId)
    if (!current || JSON.parse(String(current.value)).attemptId !== attemptId) throw new Error('Link acquisition superseded during request')
    const old = repository.latest(caseId, material.id)
    const previous = old?.value as Material | undefined
    const value = previous ? { ...material, importedAt: previous.importedAt,
      parents: [...new Map([...previous.parents, ...material.parents].map(parent => [domainDigest(parent), parent])).values()] } : material
    const revision = repository.write({ key: 'link-' + domainDigest([cacheId, value, old?.revision ?? 0]), caseId, objectId: material.id, kind: 'material',
      expectedRevision: old?.revision ?? 0, inputSnapshot: material.hash, actor, origin, value })
    const imageIds: string[] = []
    for (const image of result.images ?? []) {
      const hash = bytesHash(image.bytes), blob = join(blobs, hash + '.' + image.kind), objectId = 'material-' + hash + '-' + image.kind
      if (!existsSync(blob)) writeFileSync(blob, image.bytes, { flag: 'wx', mode: 0o600 })
      if (bytesHash(readFileSync(blob)) !== hash) throw new Error('Link image snapshot digest mismatch')
      const previous = repository.latest(caseId, objectId), oldImage = previous?.value as Material | undefined
      const parents = [...new Map([...(oldImage?.parents ?? []), { sourceId: material.id, locator: 'visible-screenshot' }].map(parent => [domainDigest(parent), parent])).values()]
      const imageMaterial: Material = oldImage ? { ...oldImage, parents } : { id: objectId, hash, kind: image.kind, title: image.title,
        paths: [], importedAt: value.importedAt, parents, blob, derived: true, coverage: 'partial', regions: [], links: [], attachments: [], images: [],
        warnings: ['仅本次远端页面的首屏截图，不代表完整文档或历史版本。需tacit_image核读。'] }
      repository.write({ key: 'link-image-' + domainDigest([objectId, parents, previous?.revision ?? 0]), caseId, objectId,
        kind: 'material', expectedRevision: previous?.revision ?? 0, inputSnapshot: hash, actor, origin, value: imageMaterial })
      imageIds.push(objectId)
    }
    const replaced = caseMaterials(repository, caseId).filter(item => item.kind === 'remote' && item.hash !== material.hash && item.paths.includes(url))
    for (const source of replaced) {
      const oldSource = repository.latest(caseId, source.id)!
      repository.write({ key: 'link-supersede-' + domainDigest([revision.id, source.id, oldSource.id]), caseId,
        objectId: source.id, kind: 'material', expectedRevision: oldSource.revision, inputSnapshot: source.hash, actor, origin,
        value: { ...source, historical: true, supersededBy: [...new Set([...(source.supersededBy ?? []), material.id])].sort() } })
    }
    const replacedIds = new Set(replaced.map(source => source.id))
    invalidateDependents(repository, caseId, repository.revisions(caseId).filter(item => item.kind === 'material' && replacedIds.has(item.objectId)).map(item => item.id),
      revision.id, '关联链接原件已有新快照，依赖旧内容的结论与成果需要复核')
    const access = { sourceId, url, state: 'recorded', attemptId, attemptNumber, generation: configuration.generation,
      diagnostics: result.diagnostics ?? [], coverage: result.coverage, warnings: result.warnings, method: result.method,
      materialId: material.id, revisionId: revision.id, imageIds, at: new Date().toISOString() }
    runtime.store.db.prepare('UPDATE tacit_link_access SET value=? WHERE id=?').run(JSON.stringify(access), cacheId)
    runtime.store.db.prepare('UPDATE tacit_link_attempt SET value=? WHERE id=?').run(JSON.stringify(access), attemptId)
    return access
  })
}
