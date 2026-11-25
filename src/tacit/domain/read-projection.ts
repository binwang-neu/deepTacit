/** Request-local reuse of derived reads. Nothing survives a response or becomes authoritative state. */
import type { DomainRepository } from './repository.ts'

interface ReadScope { version: string; values: Map<string, unknown> }
const scopes = new WeakMap<DomainRepository, ReadScope>()
const version = (repository: DomainRepository) => {
  const local = repository.store.db.prepare('SELECT total_changes() AS changes').get()!.changes
  const external = repository.store.db.prepare('PRAGMA data_version').get()!.data_version
  return local + ':' + external
}

/** Only wrap synchronous read rendering, after authentication and any awaited readiness checks. */
export function withReadProjection<T>(repository: DomainRepository, read: () => T): T {
  if (scopes.has(repository)) return read()
  scopes.set(repository, { version: version(repository), values: new Map() })
  try { return read() } finally { scopes.delete(repository) }
}

export function readProjection<T>(repository: DomainRepository, key: string, read: () => T): T {
  const scope = scopes.get(repository)
  if (!scope) return read()
  // A savepoint rollback does not change total_changes(). Never retain transactional reads.
  if (repository.store.db.isTransaction) { scope.values.clear(); return read() }
  const current = version(repository)
  if (scope.version !== current) { scope.values.clear(); scope.version = current }
  if (scope.values.has(key)) return scope.values.get(key) as T
  const value = read()
  scope.values.set(key, value)
  return value
}
