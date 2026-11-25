/** Consistent read snapshot shared by offline acceptance tools. No repository initialization or writes. */
import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { KV } from '../../kv.ts'
import type { AcceptanceRecords, LinkAccessRecord } from './acceptance.ts'
import type { Material } from '../execution/types.ts'

/** Caller owns a read transaction. Preserve array ordering for existing release state digests. */
export function readAcceptanceState(db: DatabaseSync) {
  const rows = (table: string) => db.prepare(`SELECT value FROM ${table} ORDER BY rowid`).all().map(row => JSON.parse(String(row.value)))
  const revisions = rows('tacit_revision') as AcceptanceRecords['revisions']
  const calls = rows('tacit_model_call') as AcceptanceRecords['calls'], bindings = rows('tacit_task_binding') as AcceptanceRecords['bindings']
  const archive = db.prepare('SELECT database_id,table_name,record_key,digest FROM tacit_legacy_record ORDER BY database_id,table_name,record_key').all()
  const events = rows('tacit_domain_event') as AcceptanceRecords['events'], triggers = rows('trigger') as AcceptanceRecords['triggers']
  const tickets = rows('ticket') as AcceptanceRecords['tickets'], reads = rows('tacit_read_receipt') as AcceptanceRecords['reads']
  const invalidations = db.prepare('SELECT * FROM tacit_invalidation ORDER BY revision_id,cause_id').all() as (AcceptanceRecords['invalidations'][number] & Record<string, unknown>)[]
  const budgets = rows('tacit_budget'), mandates = rows('tacit_mandate')
  const links = (db.prepare("SELECT 1 FROM sqlite_master WHERE name='tacit_link_access' AND type='table'").get()
    ? db.prepare('SELECT id,value FROM tacit_link_access ORDER BY id').all().map(row => ({ id: String(row.id), value: JSON.parse(String(row.value)) })) : []) as LinkAccessRecord[]
  const master = db.prepare('SELECT value FROM kv WHERE key=?').get(KV.runtime.masterId)
  const masterId = master && JSON.parse(String(master.value)) as string | undefined
  const stateDigest = createHash('sha256').update(JSON.stringify({ revisions, calls, bindings, archive, events, triggers, tickets, reads, invalidations, budgets, mandates, links, masterId })).digest('hex')
  return { records: { revisions, calls, bindings, events, triggers, tickets, reads, invalidations, masterId } satisfies AcceptanceRecords,
    archive, links, stateDigest }
}

/** Original bytes are outside SQLite; recheck their hashes on every packet preparation/check. */
export function inspectEvaluationOriginals(records: AcceptanceRecords, caseId: string) {
  return records.revisions.filter(revision => revision.caseId === caseId && revision.kind === 'material'
    && !records.revisions.some(other => other.caseId === caseId && other.objectId === revision.objectId && other.revision > revision.revision))
    .map(revision => {
      const source = revision.value as Material
      let valid = false
      try { valid = createHash('sha256').update(readFileSync(source.blob)).digest('hex') === source.hash } catch { /* Missing originals remain explicit gaps. */ }
      return { revisionId: revision.id, valid }
    })
}
