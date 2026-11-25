/** Verify a baseline and restore into a new directory; never replace a live state or copy credentials. */
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { inventoryDatabase } from './tacit-baseline.ts'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export function restoreBaseline(backup: string, destination?: string) {
  const root = realpathSync(backup), manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
  if (manifest.version !== 2 || !Array.isArray(manifest.databases) || !Array.isArray(manifest.blobs) || !Array.isArray(manifest.originals))
    throw new Error('Unsupported backup manifest')
  const entries: { path: string; digest: string; tables?: unknown }[] = [
    ...manifest.databases, ...manifest.blobs, ...manifest.originals.map((item: any) => ({ ...item, path: item.backup })),
  ]
  const paths = new Set<string>()
  for (const entry of entries) {
    if (typeof entry.path !== 'string' || !/^[a-f0-9]{64}$/.test(entry.digest)) throw new Error('Invalid backup entry')
    const full = resolve(root, entry.path), rel = relative(root, full)
    if (isAbsolute(entry.path) || !rel || rel === '..' || rel.startsWith('..' + sep) || paths.has(rel)) throw new Error('Unsafe or duplicate backup path')
    paths.add(rel)
    if (realpathSync(full) !== full || hash(readFileSync(full)) !== entry.digest) throw new Error('Backup file digest mismatch')
    if (entry.tables) {
      const db = new DatabaseSync(full, { readOnly: true })
      try {
        if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' || JSON.stringify(inventoryDatabase(db)) !== JSON.stringify(entry.tables))
          throw new Error('Backup database reconciliation failed')
      } finally { db.close() }
    }
  }
  if (!destination) return { verified: true, files: entries.length, restored: false }
  const target = resolve(destination)
  if (existsSync(target) || target.startsWith(root + sep)) throw new Error('Restore requires a new destination outside the backup')
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  const staging = target + '.restore-' + randomUUID()
  mkdirSync(staging, { mode: 0o700 })
  try {
    for (const entry of entries) {
      const to = resolve(staging, entry.path)
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 }); copyFileSync(resolve(root, entry.path), to); chmodSync(to, 0o600)
      if (hash(readFileSync(to)) !== entry.digest) throw new Error('Restored file digest mismatch')
    }
    copyFileSync(join(root, 'manifest.json'), join(staging, 'restored-baseline.json'))
    chmodSync(join(staging, 'restored-baseline.json'), 0o600)
    // The target must remain new. No running state directory is ever renamed or overwritten.
    if (existsSync(target)) throw new Error('Restore destination appeared during verification')
    renameSync(staging, target)
    return { verified: true, files: entries.length, restored: true, destination: target, servicesStarted: false }
  } catch (error) { rmSync(staging, { recursive: true, force: true }); throw error }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { backup: { type: 'string' }, destination: { type: 'string' } } })
  if (!values.backup) throw new Error('--backup required; omit --destination for verification only')
  process.stdout.write(JSON.stringify(restoreBaseline(values.backup, values.destination), null, 2) + '\n')
}
