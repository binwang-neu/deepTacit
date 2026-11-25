#!/usr/bin/env node
/** Offline retained-data status, SQLite export, and explicit purge commands. */
import { defaultStateDir } from './plugin-identity.ts'
import { dataStatus, exportData, purgeData } from './tacit/data-lifecycle.ts'

function value(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  if (index < 0) return undefined
  const result = process.argv[index + 1]
  if (!result || result.startsWith('--')) throw new Error(`${name} requires a value`)
  return result
}
const command = process.argv[2]
try {
  const stateDir = value('--state-dir') ?? defaultStateDir()
  if (command === 'status') console.log(JSON.stringify(dataStatus(stateDir), null, 2))
  else if (command === 'export') {
    const target = value('--target')
    if (!target) throw new Error('export requires --target <absolute-new-sqlite-path>')
    console.log(JSON.stringify({ exported: exportData(stateDir, target) }, null, 2))
  } else if (command === 'purge') {
    const confirmation = value('--confirm')
    if (!confirmation) throw new Error('purge requires --confirm <exact-absolute-state-directory>')
    purgeData(stateDir, confirmation); console.log(JSON.stringify({ purged: stateDir }))
  } else throw new Error('Usage: deeptacit-data <status|export|purge> [--state-dir /absolute/path] [--target /absolute/new.sqlite] [--confirm /absolute/path]')
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1
}
