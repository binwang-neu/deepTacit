/** Lossless, read-only legacy inspection and idempotent import. Never opens the legacy writers. */
import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import type { DomainRepository } from './repository.ts'
import { canonical, domainDigest } from './repository.ts'

const FORMATS = new Map([
  [0x54414354, new Set(['tacit_case', 'tacit_result', 'tacit_event', 'tacit_source', 'tacit_analysis'])],
  [0x44545831, new Set(['execution_run', 'execution_review', 'execution_lease', 'execution_component', 'execution_evaluation'])],
])
export interface LegacyRow { table: string; key: string; digest: string; value: Record<string, unknown> }
export interface MigrationInventory {
  databaseId: string; source: string; applicationId: number; version: number; digest: string;
  tables: { name: string; count: number; digest: string }[]; rows: LegacyRow[]
}
const quoted = (value: string) => '"' + value.replaceAll('"', '""') + '"'
export function inspectLegacy(path: string, databaseId: string): MigrationInventory {
  if (!databaseId || databaseId.length > 200) throw new Error('A stable legacy database identity is required')
  const db = new DatabaseSync(resolve(path), { readOnly: true })
  try {
    db.exec('BEGIN')
    const applicationId = Number(db.prepare('PRAGMA application_id').get()!.application_id)
    const version = Number(db.prepare('PRAGMA user_version').get()!.user_version)
    const allowed = FORMATS.get(applicationId)
    if (!allowed || version < 1 || version > 2) throw new Error('Unsupported legacy database format')
    if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('Corrupt legacy database')
    const rows: LegacyRow[] = [], tables: MigrationInventory['tables'] = []
    for (const entry of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
      const table = String(entry.name)
      if (!allowed.has(table)) throw new Error('Unmapped legacy table: ' + table)
      const columns = db.prepare('SELECT name,pk FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').all(table).map(row => String(row.name))
      if (!columns.length) throw new Error('Legacy table lacks a stable primary key: ' + table)
      const values = db.prepare(`SELECT * FROM ${quoted(table)}`).all().map(value => {
        const key = canonical(columns.map(column => value[column]))
        return { table, key, digest: domainDigest(value), value }
      }).sort((a, b) => a.key.localeCompare(b.key))
      rows.push(...values)
      tables.push({ name: table, count: values.length, digest: domainDigest(values.map(row => [row.key, row.digest])) })
    }
    // Check references without attempting to repair or drop invalid history.
    const keys = (table: string) => new Set(rows.filter(row => row.table === table).map(row => canonical([row.value.project, row.value.id])))
    const cases = keys('tacit_case'), runs = keys('execution_run'), results = keys('tacit_result')
    for (const row of rows) {
      const value = row.value
      if (value.case_id !== undefined && applicationId === 0x54414354 && row.table !== 'tacit_case'
        && !cases.has(canonical([value.project, value.case_id]))) throw new Error('Dangling legacy case reference')
      if (value.run_id !== undefined && !runs.has(canonical([value.project, value.run_id]))) throw new Error('Dangling legacy run reference')
      if (row.table === 'tacit_analysis') {
        const job = JSON.parse(String(value.value))
        if (job.resultId && !results.has(canonical([value.project, job.resultId]))) throw new Error('Dangling legacy analysis result')
      }
    }
    return { databaseId, source: resolve(path), applicationId, version, digest: domainDigest(tables), tables, rows }
  } finally { db.close() }
}
export function importLegacy(repository: DomainRepository, inventory: MigrationInventory) {
  const allowed = FORMATS.get(inventory.applicationId)
  if (!allowed || inventory.version < 1 || inventory.version > 2 || domainDigest(inventory.tables) !== inventory.digest)
    throw new Error('Legacy inventory header digest mismatch')
  if (new Set(inventory.tables.map(table => table.name)).size !== inventory.tables.length
    || new Set(inventory.rows.map(row => canonical([row.table, row.key]))).size !== inventory.rows.length)
    throw new Error('Duplicate legacy inventory identity')
  for (const table of inventory.tables) {
    if (!allowed.has(table.name)) throw new Error('Unmapped legacy table: ' + table.name)
    const rows = inventory.rows.filter(row => row.table === table.name).sort((a, b) => a.key.localeCompare(b.key))
    if (rows.length !== table.count || domainDigest(rows.map(row => [row.key, row.digest])) !== table.digest)
      throw new Error('Legacy inventory table digest mismatch')
  }
  if (inventory.rows.some(row => !inventory.tables.some(table => table.name === row.table))) throw new Error('Unmanifested legacy row')
  return repository.store.atomic(() => {
    const db = repository.store.db
    const before = db.prepare('SELECT COUNT(*) n FROM tacit_legacy_record WHERE database_id=?').get(inventory.databaseId)!
    if (Number(before.n) > inventory.rows.length) throw new Error('Legacy history shrank; refusing destructive reconciliation')
    for (const row of inventory.rows) {
      if (domainDigest(row.value) !== row.digest) throw new Error('Legacy inventory digest mismatch')
      const old = db.prepare('SELECT digest FROM tacit_legacy_record WHERE database_id=? AND table_name=? AND record_key=?')
        .get(inventory.databaseId, row.table, row.key)
      if (old && old.digest !== row.digest) throw new Error('Previously imported legacy record changed; use a new frozen snapshot identity')
      db.prepare('INSERT OR IGNORE INTO tacit_legacy_record VALUES(?,?,?,?,?)')
        .run(inventory.databaseId, row.table, row.key, row.digest, canonical(row.value))
    }
    for (const table of inventory.tables) {
      const actual = db.prepare('SELECT record_key,digest FROM tacit_legacy_record WHERE database_id=? AND table_name=? ORDER BY record_key')
        .all(inventory.databaseId, table.name).sort((a, b) => String(a.record_key).localeCompare(String(b.record_key)))
      if (actual.length !== table.count || domainDigest(actual.map(row => [row.record_key, row.digest])) !== table.digest)
        throw new Error('Legacy import reconciliation failed: ' + table.name)
    }
    return { databaseId: inventory.databaseId, rows: inventory.rows.length, inserted: inventory.rows.length - Number(before.n),
      digest: inventory.digest, reconciled: true as const }
  })
}
