/** Read existing execution owners before an external watchdog considers a restart. */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export type RestartProtection = 'idle' | 'model_call_unsettled' | 'harness_step_unsettled' | 'execution_state_unreadable'

export function restartProtection(state: string): RestartProtection {
  const path = join(state, 'orchestrator.sqlite')
  if (!existsSync(path)) return 'idle'
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    // This is a diagnostic reader of the shared ledger, never another execution owner.
    if (db.prepare("SELECT 1 FROM tacit_model_call WHERE state IN ('reserved','dispatched') LIMIT 1").get()) return 'model_call_unsettled'
    const sessions = new Set<string>()
    const master = db.prepare("SELECT value FROM kv WHERE key='master-id'").get()
    if (master) sessions.add(JSON.parse(String(master.value)))
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='tacit_domain_meta' AND type='table'").get()) {
      for (const row of db.prepare("SELECT key FROM tacit_domain_meta WHERE key GLOB 'case-coordinator:*'").all())
        sessions.add(String(row.key).slice('case-coordinator:'.length))
    }
    for (const row of db.prepare(`SELECT DISTINCT session_id FROM tacit_task_binding
      WHERE ticket_id IN (SELECT id FROM ticket WHERE json_extract(value,'$.ended') IS NULL)` ).all()) {
      sessions.add(String(row.session_id))
    }
    for (const session of sessions) {
      // Session identities come from the Store, but must still remain local filenames.
      if (!/^[a-zA-Z0-9_-]+$/.test(session)) return 'execution_state_unreadable'
      const projection = join(state + '.host', 'harness', 'storages', 'session_projcache', 'sessions', session + '.json')
      if (!existsSync(projection)) return 'execution_state_unreadable'
      const rows = JSON.parse(readFileSync(projection, 'utf8')).record.rows
      const stats = rows.sessionStats.val, outline = rows.turnOutline.val
      // A turn claims input before its first step/model reservation. Protect that
      // interval too; turnOutline.draft is response text, not a live-turn marker.
      if (rows.turnBoundary?.val?.openTurnStartSeq != null || stats.openStep != null || Object.keys(stats.pendingCalls ?? {}).length || outline.draft)
        return 'harness_step_unsettled'
    }
    return 'idle'
  } catch {
    // An unreadable ledger/projection cannot establish that terminating the host is safe.
    return 'execution_state_unreadable'
  } finally { db?.close() }
}
