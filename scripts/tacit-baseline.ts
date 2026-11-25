/** Read-only source inventory and online SQLite backups; never copies credentials. */
import { backup, DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
const json = (value: unknown) => JSON.stringify(value, (_key, item: unknown) =>
  typeof item === 'bigint' ? String(item) : item instanceof Uint8Array ? Buffer.from(item).toString('base64') : item)
export function inventoryDatabase(db: DatabaseSync) {
  return db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(table => {
    const rows = db.prepare(`SELECT * FROM ${quote(String(table.name))}`).all().map(json).sort()
    return { table: String(table.name), rows: rows.length, schema: String(table.sql),
      digest: createHash('sha256').update(json(rows)).digest('hex') }
  })
}
function files(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const path = join(root, entry.name)
    return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : []
  })
}
async function fileDigest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
export async function baseline(sourceRoot: string, destination: string, materials?: string) {
  const source = resolve(sourceRoot), output = resolve(destination)
  if (output === source || output.startsWith(source + '/')) throw new Error('Backup destination must be outside the inventoried state tree')
  if (existsSync(output)) throw new Error('Backup destination already exists; choose a new directory')
  const paths = files(source).filter(path => path.endsWith('.sqlite'))
  mkdirSync(output, { recursive: true, mode: 0o700 })
  const databases = []
  for (const path of paths) {
    const target = join(output, relative(source, path))
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    const live = new DatabaseSync(path, { readOnly: true })
    try { await backup(live, target) } finally { live.close() }
    chmodSync(target, 0o600)
    // Derive the manifest from the consistent backup, not from a changing source.
    const snapshot = new DatabaseSync(target, { readOnly: true })
    try {
      if (snapshot.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('Invalid SQLite backup')
      databases.push({ path: relative(source, path), digest: await fileDigest(target), tables: inventoryDatabase(snapshot) })
    } finally { snapshot.close() }
  }
  const originals = materials ? await Promise.all(files(resolve(materials)).map(async path => {
    const name = relative(resolve(materials), path), target = join(output, 'originals', name), digest = await fileDigest(path)
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); copyFileSync(path, target); chmodSync(target, 0o600)
    if (await fileDigest(target) !== digest) throw new Error('Original backup verification failed')
    return { path: name, backup: relative(output, target), bytes: statSync(path).size, digest }
  })) : []
  // Copy only content-addressed blobs from state, never env, cookies, browser profiles or credentials.
  const blobs = []
  for (const path of files(source).filter(path => relative(source, path).split('/').includes('blobs') && /^[a-f0-9]{64}\.[a-z0-9.]+$/.test(path.split('/').at(-1)!))) {
    const target = join(output, relative(source, path)), digest = await fileDigest(path)
    if (path.split('/').at(-1)!.slice(0, 64) !== digest) throw new Error('Content-addressed blob digest mismatch: ' + relative(source, path))
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); copyFileSync(path, target); chmodSync(target, 0o600)
    if (await fileDigest(target) !== digest) throw new Error('Blob backup verification failed')
    blobs.push({ path: relative(source, path), digest, bytes: statSync(target).size })
  }
  const manifest = { version: 2, createdAt: new Date().toISOString(), source, materials: materials ? resolve(materials) : undefined,
    databases, originals, blobs, note: 'Per-database consistent online backups and verified content-addressed blobs. Final cross-database migration requires the legacy writer to stop.' }
  writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  return manifest
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { state: { type: 'string' }, output: { type: 'string' }, materials: { type: 'string' } } })
  if (!values.state || !values.output) throw new Error('--state and --output are required')
  const result = await baseline(values.state, values.output, values.materials)
  process.stdout.write(JSON.stringify({ databases: result.databases.length, originals: result.originals.length, output: resolve(values.output) }) + '\n')
}
