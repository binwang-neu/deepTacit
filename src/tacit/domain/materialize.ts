/** Explicit legacy-to-domain mapping. Files are verified before the shared transaction starts. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, chmodSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { bytesHash } from '../ingest/index.ts'
import type { Material, Run } from '../execution/types.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { importLegacy, type MigrationInventory } from './migration.ts'
import { safeRegions } from '../data-policy.ts'
import { discoverLinks } from '../ingest/discovery.ts'
import type { WorkSource } from '../model.ts'

function contentIndex(root: string): Map<string, string> {
  const found = new Map<string, string>()
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) throw new Error('Migration blob root contains a symbolic link')
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && /^[a-f0-9]{64}\.[a-z0-9.]+$/.test(entry.name)) found.set(entry.name, path)
    }
  }
  walk(root); return found
}
export function materializeLegacy(repository: DomainRepository | undefined, inventory: MigrationInventory,
  options: { namespace: string; blobs: string; destination: string; dryRun?: boolean }) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(options.namespace)) throw new Error('A stable migration namespace is required')
  const index = contentIndex(options.blobs), files = new Map<string, { path: string; target: string; hash: string }>()
  const raw = inventory.rows.filter(row => typeof row.value.value === 'string').map(row => ({ table: row.table, row: row.value, value: JSON.parse(String(row.value.value)) }))
  const nativeId = (project: string, id: string) => 'legacy-case-' + domainDigest([options.namespace, project, id])
  const pasted = raw.filter(entry => entry.table === 'tacit_source').map(entry => {
    const source = entry.value as WorkSource
    if (bytesHash(source.text) !== source.hash) throw new Error('Legacy text source digest mismatch: ' + source.id)
    const regions = safeRegions(source.lines.map(line => ({ id: line.id, locator: 'line:' + line.number, text: line.text })))
    const discovered = discoverLinks(regions)
    const material: Material = { id: source.id, title: source.title, hash: source.hash, kind: 'txt', paths: [], parents: [],
      importedAt: source.at, blob: join(options.destination, source.hash + '.txt'), coverage: 'complete', regions,
      warnings: discovered.warnings, links: discovered.links, attachments: [], images: [] }
    return { project: String(entry.row.project), caseId: source.caseId, material, text: source.text }
  })
  const resolveBlob = (source: Material) => {
    const name = basename(source.blob), path = index.get(name)
    if (!path || !name.startsWith(source.hash + '.') || bytesHash(readFileSync(path)) !== source.hash)
      throw new Error('Missing or changed original snapshot: ' + source.id + ' / ' + name)
    const target = join(options.destination, name)
    files.set(source.hash, { path, target, hash: source.hash })
    return { ...source, blob: target }
  }
  // Reassemble partitions using archive-shaped rows without opening a legacy writer.
  const runs: { project: string; run: Run }[] = []
  for (const entry of raw.filter(entry => entry.table === 'execution_run')) {
    const core = entry.value, project = String(entry.row.project)
    const parts = raw.filter(item => item.table === 'execution_component' && item.row.project === project && item.row.run_id === core.id)
    const list = (kind: string) => parts.filter(part => part.row.kind === kind).sort((a, b) => Number(a.row.item_key) - Number(b.row.item_key)).map(part => part.value)
    const run = Array.isArray(core.sources) ? core : { ...core,
      sources: list('sources').map(source => ({ ...source, regions: list('region:' + source.id) })), output: list('output')[0], evidence: list('evidence'), knowledge: list('knowledge') }
    run.sources = run.sources.map(resolveBlob); runs.push({ project, run })
  }
  if (!options.dryRun) {
    mkdirSync(options.destination, { recursive: true, mode: 0o700 })
    for (const file of files.values()) {
      if (!existsSync(file.target)) copyFileSync(file.path, file.target)
      chmodSync(file.target, 0o600)
      if (bytesHash(readFileSync(file.target)) !== file.hash) throw new Error('Destination snapshot digest mismatch')
    }
    for (const { material, text } of pasted) {
      if (!existsSync(material.blob)) writeFileSync(material.blob, text, { flag: 'wx', mode: 0o600 })
      if (bytesHash(readFileSync(material.blob)) !== material.hash) throw new Error('Migrated text snapshot digest mismatch')
    }
  }
  if (options.dryRun) return { namespace: options.namespace, runs: runs.length, blobs: files.size, nativeCases: new Set([
    ...runs.map(({ project, run }) => nativeId(project, run.caseId)), ...raw.filter(item => item.table === 'tacit_case').map(item => nativeId(String(item.row.project), item.value.id)) ]).size, dryRun: true }
  if (!repository) throw new Error('A destination repository is required for import')
  return repository.store.atomic(() => {
    const archive = importLegacy(repository, inventory)
    repository.store.db.exec(`CREATE TABLE IF NOT EXISTS tacit_legacy_alias(namespace TEXT NOT NULL,project TEXT NOT NULL,kind TEXT NOT NULL,
      legacy_id TEXT NOT NULL,native_id TEXT NOT NULL,database_id TEXT NOT NULL,PRIMARY KEY(namespace,project,kind,legacy_id));`)
    const alias = (project: string, kind: string, id: string, target: string) => {
      const old = repository.store.db.prepare('SELECT native_id,database_id FROM tacit_legacy_alias WHERE namespace=? AND project=? AND kind=? AND legacy_id=?')
        .get(options.namespace, project, kind, id)
      if (old && (old.native_id !== target || old.database_id !== inventory.databaseId && kind !== 'case'))
        throw new Error('Migration namespace alias collision; use a distinct namespace')
      repository.store.db.prepare('INSERT OR IGNORE INTO tacit_legacy_alias VALUES(?,?,?,?,?,?)')
        .run(options.namespace, project, kind, id, target, inventory.databaseId)
    }
    const write = (caseId: string, objectId: string, kind: 'case' | 'material' | 'candidate' | 'review', value: unknown) => {
      const old = repository.latest(caseId, objectId)
      if (old && old.origin !== 'legacy') throw new Error('Migration cannot overwrite a live domain object')
      if (old && domainDigest(old.value) === domainDigest(value)) return old
      return repository.write({ key: 'migration-' + domainDigest([options.namespace, caseId, objectId, value]), caseId, objectId, kind,
        expectedRevision: old?.revision ?? 0, inputSnapshot: 'legacy-' + domainDigest(value), actor: 'migration', origin: 'legacy', value })
    }
    for (const entry of raw.filter(item => item.table === 'tacit_case')) {
      const project = String(entry.row.project), target = nativeId(project, entry.value.id)
      write(target, target, 'case', { ...entry.value, legacy: { namespace: options.namespace, databaseId: inventory.databaseId, project, id: entry.value.id }, readOnlyHistory: true })
      alias(project, 'case', entry.value.id, target)
    }
    for (const { project, caseId, material } of pasted) {
      const target = nativeId(project, caseId)
      alias(project, 'source', material.id, material.id); write(target, material.id, 'material', material)
    }
    for (const entry of raw.filter(item => item.table === 'tacit_result')) {
      const project = String(entry.row.project), result = entry.value, caseId = nativeId(project, result.caseId)
      const objectId = 'legacy-result-' + domainDigest([options.namespace, project, result.id])
      write(caseId, objectId, 'candidate', { legacyResult: result, readOnlyHistory: true })
      alias(project, 'result', result.id, objectId)
    }
    for (const { project, run } of runs.sort((a, b) => a.run.at.localeCompare(b.run.at))) {
      const caseId = nativeId(project, run.caseId), objectId = 'legacy-run-' + domainDigest([options.namespace, project, run.id])
      if (!repository.latest(caseId, caseId)) write(caseId, caseId, 'case', { title: run.objective, objective: run.objective,
        scope: run.scope, createdAt: run.at, legacy: { namespace: options.namespace, databaseId: inventory.databaseId, project, id: run.caseId }, readOnlyHistory: true })
      alias(project, 'case', run.caseId, caseId); alias(project, 'run', run.id, objectId)
      for (const source of run.sources) write(caseId, source.id, 'material', source)
      if (run.output) write(caseId, objectId, 'candidate', { output: run.output, evidence: run.evidence ?? [], knowledge: run.knowledge ?? [],
        legacy: { databaseId: inventory.databaseId, project, runId: run.id, at: run.at, status: run.status }, readOnlyHistory: true })
      for (const review of raw.filter(item => item.table === 'execution_review' && item.row.project === project && item.row.run_id === run.id)) {
        const reviewId = 'legacy-review-' + domainDigest([options.namespace, project, review.value.id])
        write(caseId, reviewId, 'review', { ...review.value, legacy: { databaseId: inventory.databaseId, project, runId: run.id }, readOnlyHistory: true })
        alias(project, 'review', review.value.id, reviewId)
      }
    }
    return { ...archive, namespace: options.namespace, blobs: files.size, materializedRuns: runs.length, readOnlyHistory: true }
  })
}
