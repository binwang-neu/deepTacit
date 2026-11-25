/** Explicit retained-data lifecycle for the installed plugin. Disable/uninstall never call purge. */
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { ACTIVE_MARKER as ACTIVE, DATA_SENTINEL as SENTINEL, PLUGIN_ID, isDataPluginId, type DataPluginId } from '../plugin-identity.ts'

interface Marker { plugin: DataPluginId; pid: number; nonce: string; startedAt: string }

function json(path: string): unknown { return JSON.parse(readFileSync(path, 'utf8')) }
function statePath(raw: string): string {
  if (!isAbsolute(raw)) throw new Error('DeepTacit state directory must be absolute')
  return resolve(raw)
}
function marker(stateDir: string): Marker | undefined {
  const path = join(stateDir, ACTIVE)
  if (!existsSync(path)) return undefined
  const value = json(path) as Partial<Marker>
  if (!isDataPluginId(value.plugin) || !Number.isSafeInteger(value.pid) || Number(value.pid) <= 0 || typeof value.nonce !== 'string' || typeof value.startedAt !== 'string')
    throw new Error('DeepTacit active marker is invalid; refusing data operation')
  return value as Marker
}
function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
function sentinelState(stateDir: string): 'valid' | 'missing' | 'invalid' {
  const path = join(stateDir, SENTINEL)
  if (!existsSync(path)) return 'missing'
  try { return isDataPluginId((json(path) as { plugin?: unknown }).plugin) ? 'valid' : 'invalid' } catch { return 'invalid' }
}
function validSentinel(stateDir: string): boolean { return sentinelState(stateDir) === 'valid' }
/** Adopt only a recognizable iteration-1 DeepTacit database; never mark an arbitrary non-empty directory purgeable. */
function legacyPluginData(stateDir: string): boolean {
  const database = join(stateDir, 'orchestrator.sqlite')
  if (!existsSync(database)) return false
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(database, { readOnly: true })
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => String(row.name)))
    if (!tables.has('kv') || !['tacit_revision', 'tacit_mandate', 'tacit_task_intent'].some(table => tables.has(table))) return false
    const schema = db.prepare("SELECT value FROM kv WHERE key='schema'").get()
    return !!schema && Number.isSafeInteger(JSON.parse(String(schema.value)))
  } catch { return false } finally { db?.close() }
}
export function beginDataLifecycle(rawStateDir: string): () => void {
  const stateDir = statePath(rawStateDir)
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const existing = marker(stateDir)
  if (existing && processAlive(existing.pid)) throw new Error(`DeepTacit data is already active in process ${existing.pid}`)
  const sentinel = join(stateDir, SENTINEL), entries = readdirSync(stateDir)
  if (existsSync(sentinel)) {
    if (!validSentinel(stateDir)) throw new Error('DeepTacit data sentinel is invalid; refusing to activate this state directory')
  } else {
    if (entries.length && !legacyPluginData(stateDir)) throw new Error('DeepTacit state directory is non-empty and has no valid plugin ownership sentinel')
    writeFileSync(sentinel, JSON.stringify({ plugin: PLUGIN_ID, retention: 'disable-and-uninstall-retain' }) + '\n', { mode: 0o600, flag: 'wx' })
  }
  const current: Marker = { plugin: PLUGIN_ID, pid: process.pid, nonce: randomUUID(), startedAt: new Date().toISOString() }
  writeFileSync(join(stateDir, ACTIVE), JSON.stringify(current) + '\n', { mode: 0o600 })
  return () => {
    try { if (marker(stateDir)?.nonce === current.nonce) unlinkSync(join(stateDir, ACTIVE)) } catch { /* Fail closed: a retained marker prevents purge. */ }
  }
}
export function dataStatus(rawStateDir: string) {
  const stateDir = statePath(rawStateDir), current = marker(stateDir)
  return { plugin: PLUGIN_ID, stateDir, database: join(stateDir, 'orchestrator.sqlite'), retainedByDefault: true,
    ownership: sentinelState(stateDir), active: !!current && processAlive(current.pid),
    ...(current ? { marker: { pid: current.pid, startedAt: current.startedAt } } : {}) }
}
export function exportData(rawStateDir: string, rawTarget: string): string {
  const stateDir = statePath(rawStateDir), target = statePath(rawTarget), database = join(stateDir, 'orchestrator.sqlite')
  if (!existsSync(database)) throw new Error('DeepTacit database does not exist')
  if (existsSync(target)) throw new Error('Export target already exists')
  mkdirSync(resolve(target, '..'), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(database)
  try { db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`) } finally { db.close() }
  return target
}
export function purgeData(rawStateDir: string, confirmation: string): void {
  const stateDir = statePath(rawStateDir), sentinel = join(stateDir, SENTINEL)
  if (confirmation !== stateDir) throw new Error('Purge confirmation must exactly equal the absolute state directory')
  if (!existsSync(sentinel) || !validSentinel(stateDir))
    throw new Error('DeepTacit data sentinel is missing or invalid; refusing purge')
  const current = marker(stateDir)
  if (current && processAlive(current.pid)) throw new Error(`DeepTacit plugin is active in process ${current.pid}; disable it before purge`)
  rmSync(stateDir, { recursive: true, force: false })
}
