/** Transactional, independently versioned DeepTacit domain schema migrations. */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Store } from '../../app/store.ts'

export const TACIT_SCHEMA_VERSION = 2
export const TACIT_SKILLS_SCHEMA_VERSION = 7
export const TACIT_WORK_GRAPH_SCHEMA_VERSION = 1

function hasTable(store: Store, name: string): boolean {
  return !!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
}
function version(store: Store, key: string): number {
  if (!hasTable(store, 'tacit_domain_meta')) return 0
  const row = store.db.prepare('SELECT value FROM tacit_domain_meta WHERE key=?').get(key)
  if (!row) return 0
  const parsed = Number(row.value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`Invalid DeepTacit ${key} schema version`)
  return parsed
}
function sqlPath(path: string): string { return `'${path.replaceAll("'", "''")}'` }

/** Make a complete SQLite backup before changing an existing DeepTacit schema. */
export function backupTacitDatabase(store: Store, stateDir: string, fromVersion: number): string {
  const directory = join(stateDir, 'backups')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-')
  const target = join(directory, `orchestrator.before-tacit-v${fromVersion}-to-v${TACIT_SCHEMA_VERSION}.${stamp}.sqlite`)
  store.db.exec(`VACUUM INTO ${sqlPath(target)}`)
  return target
}

/** Refuse future schemas and destructive downgrade; migrate older schemas atomically. */
export function migrateTacitSchema(store: Store, stateDir: string): { from: number; to: number; backup?: string } {
  const recorded = version(store, 'schema')
  // Iteration 1 had domain tables but no version record; treat that shape as v1 so it is backed up before alteration.
  const from = recorded === 0 && ['tacit_revision', 'tacit_mandate', 'tacit_task_intent'].some(name => hasTable(store, name)) ? 1 : recorded
  if (from > TACIT_SCHEMA_VERSION) throw new Error(`Unsupported DeepTacit domain schema ${from}: newer than supported ${TACIT_SCHEMA_VERSION}; downgrade is refused`)
  const skills = version(store, 'skills_schema')
  if (skills > TACIT_SKILLS_SCHEMA_VERSION) throw new Error(`Unsupported DeepTacit skill schema ${skills}: newer than supported ${TACIT_SKILLS_SCHEMA_VERSION}; downgrade is refused`)
  const graph = version(store, 'work_graph_schema')
  if (graph > TACIT_WORK_GRAPH_SCHEMA_VERSION) throw new Error('Unsupported future work graph schema; downgrade is refused')
  if (from === TACIT_SCHEMA_VERSION && skills === TACIT_SKILLS_SCHEMA_VERSION && graph === TACIT_WORK_GRAPH_SCHEMA_VERSION) return { from, to: from }
  const backup = from > 0 ? backupTacitDatabase(store, stateDir, from) : undefined
  store.atomic(() => {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS tacit_domain_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_mandate(id TEXT PRIMARY KEY,case_id TEXT NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_revision(id TEXT PRIMARY KEY,case_id TEXT NOT NULL,object_id TEXT NOT NULL,
        revision INTEGER NOT NULL,value TEXT NOT NULL,UNIQUE(case_id,object_id,revision));
      CREATE TABLE IF NOT EXISTS tacit_domain_event(id TEXT PRIMARY KEY,case_id TEXT NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_task_binding(ticket_id TEXT NOT NULL,assignment_id TEXT NOT NULL,
        session_id TEXT NOT NULL,case_id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(ticket_id,assignment_id));
      CREATE TABLE IF NOT EXISTS tacit_command_receipt(key TEXT PRIMARY KEY,request_hash TEXT NOT NULL,revision_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_tool_receipt(key TEXT PRIMARY KEY,request_hash TEXT NOT NULL,revision_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_read_receipt(id TEXT PRIMARY KEY,case_id TEXT NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_invalidation(revision_id TEXT NOT NULL,cause_id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(revision_id,cause_id));
      CREATE TABLE IF NOT EXISTS tacit_link_attempt(id TEXT PRIMARY KEY,case_id TEXT NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_skill_access(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_skill_review_delivery(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_skill_delivery(access_id TEXT NOT NULL,call_id TEXT NOT NULL,PRIMARY KEY(access_id,call_id));
      CREATE TABLE IF NOT EXISTS tacit_legacy_record(database_id TEXT NOT NULL,table_name TEXT NOT NULL,
        record_key TEXT NOT NULL,digest TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(database_id,table_name,record_key));
      CREATE INDEX IF NOT EXISTS tacit_revision_case ON tacit_revision(case_id,object_id,revision);
      CREATE INDEX IF NOT EXISTS tacit_binding_session ON tacit_task_binding(session_id);
      CREATE TABLE IF NOT EXISTS tacit_task_intent(event_id TEXT PRIMARY KEY,role TEXT NOT NULL,input_snapshot TEXT NOT NULL,scope TEXT NOT NULL DEFAULT '{}');
      CREATE TABLE IF NOT EXISTS tacit_link_access(id TEXT PRIMARY KEY,case_id TEXT NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_investigation_command(case_id TEXT NOT NULL,request_key TEXT NOT NULL,request_hash TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(case_id,request_key));
      CREATE TABLE IF NOT EXISTS tacit_signature_audit(revision_id TEXT PRIMARY KEY,principal_id TEXT NOT NULL,peer_id TEXT NOT NULL,value TEXT NOT NULL);
    `)
    if (!store.db.prepare("SELECT 1 FROM pragma_table_info('tacit_task_intent') WHERE name='scope'").get())
      store.db.exec("ALTER TABLE tacit_task_intent ADD COLUMN scope TEXT NOT NULL DEFAULT '{}'")
    store.db.prepare("INSERT INTO tacit_domain_meta VALUES('schema',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(TACIT_SCHEMA_VERSION))
    store.db.prepare("INSERT INTO tacit_domain_meta VALUES('work_graph_schema',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(TACIT_WORK_GRAPH_SCHEMA_VERSION))
    store.db.prepare("INSERT INTO tacit_domain_meta VALUES('skills_schema',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(TACIT_SKILLS_SCHEMA_VERSION))
    store.db.prepare("INSERT INTO tacit_domain_meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(`migration_${TACIT_SCHEMA_VERSION}`, JSON.stringify({ from, to: TACIT_SCHEMA_VERSION, migratedAt: new Date().toISOString(), backup: backup ?? null }))
  })
  return { from, to: TACIT_SCHEMA_VERSION, ...(backup ? { backup } : {}) }
}
