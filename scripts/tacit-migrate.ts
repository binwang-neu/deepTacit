/** Dry-run never opens a destination. Imports preserve raw rows, IDs, provenance and old execution history. */
import { parseArgs } from 'node:util'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'
import { lockSync } from 'proper-lockfile'
import { Store } from '../src/app/store.ts'
import { Effects } from '../src/app/effects.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { inspectLegacy, importLegacy } from '../src/tacit/domain/migration.ts'
import { materializeLegacy } from '../src/tacit/domain/materialize.ts'

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { source: { type: 'string' }, identity: { type: 'string' }, state: { type: 'string' },
    namespace: { type: 'string' }, blobs: { type: 'string' }, 'dry-run': { type: 'boolean' } } })
  if (!values.source || !values.identity) throw new Error('--source and --identity are required')
  const inventory = inspectLegacy(values.source, values.identity)
  if (!!values.namespace !== !!values.blobs) throw new Error('--namespace and --blobs are required together for native materialization')
  if (values['dry-run']) {
    const { rows, ...report } = inventory
    const materialization = values.namespace ? materializeLegacy(undefined, inventory, { namespace: values.namespace, blobs: resolve(values.blobs!), destination: '/dry-run-unused', dryRun: true }) : undefined
    process.stdout.write(JSON.stringify({ ...report, rowCount: rows.length, dryRun: true, materialization }, null, 2) + '\n')
  } else {
    if (!values.state) throw new Error('--state is required for import; use --dry-run for inspection')
    const directory = resolve(values.state)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const release = lockSync(directory, { stale: 30_000 })
    let store: Store | undefined
    try {
      store = new Store(join(directory, 'orchestrator.sqlite'))
      const repository = new DomainRepository(store, new Effects(store, new HealthBoard()))
      const result = values.namespace ? materializeLegacy(repository, inventory,
        { namespace: values.namespace, blobs: resolve(values.blobs!), destination: join(directory, 'blobs') }) : importLegacy(repository, inventory)
      process.stdout.write(JSON.stringify(result, null, 2) + '\n')
    } finally { try { store?.close() } finally { release() } }
  }
}
